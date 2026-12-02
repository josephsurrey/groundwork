import { describe, expect, it } from "vitest";
import type {
  GroundworkCreateTaskOutboxPayload,
  GroundworkLifecycleEventOutboxPayload,
  GroundworkManualConnectivity,
  GroundworkOutboxRecord,
  GroundworkStoredBlob,
  GroundworkTask,
  GroundworkTaskEvent,
  OfflineStore,
} from "./types";
import type { SyncBackend, SyncReplayContext } from "./sync";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
} from "./offline";
import { createSimulatedSyncBackend } from "./sim-backend";
import { createSyncEngine } from "./sync";
import { TASK_LIFECYCLE_MESSAGES } from "./task-validation";

/**
 * F-042 (PROP-25): the simulated sync backend's own suite. The consumer
 * suites (offline-flush) drive the backend through the whole adapter; this
 * suite pins the backend-side replay contract directly — ordered flush,
 * idempotent re-flush, refusal outcomes, client-minted-id acceptance, and
 * the error-injection paths (missing blobs, unknown records) the sync
 * engine relies on. Photo objects are asserted by metadata only (the
 * text-only working agreement).
 */

const GARDENER = "gardener@groundwork.test";

function buildTask(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-0001",
    villageKey: "default",
    description: "Trim the hedge by villa 4",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: GARDENER,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function buildEvent(overrides: Partial<GroundworkTaskEvent> = {}): GroundworkTaskEvent {
  return {
    id: "event-0001",
    taskId: "task-0001",
    type: "created",
    actorId: GARDENER,
    at: "2026-01-01T00:00:00.000Z",
    payload: { description: "Trim the hedge by villa 4" },
    ...overrides,
  };
}

function createRecord(
  task: GroundworkTask = buildTask(),
  event: GroundworkTaskEvent = buildEvent(),
  blobRefs?: GroundworkOutboxRecord["blobRefs"],
): GroundworkOutboxRecord {
  const payload: GroundworkCreateTaskOutboxPayload = { task, createdEvent: event };
  return {
    id: "outbox-create-1",
    kind: "create-task",
    payload,
    ...(blobRefs === undefined ? {} : { blobRefs }),
    state: "pending",
    attempts: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    seq: 1,
  };
}

function lifecycleRecord(
  event: GroundworkTaskEvent,
  taskAfter: GroundworkTask,
  blobRefs?: GroundworkOutboxRecord["blobRefs"],
): GroundworkOutboxRecord {
  const payload: GroundworkLifecycleEventOutboxPayload = { event, taskAfter };
  return {
    id: "outbox-lifecycle-1",
    kind: "lifecycle-event",
    payload,
    ...(blobRefs === undefined ? {} : { blobRefs }),
    state: "pending",
    attempts: 0,
    createdAt: "2026-01-01T00:01:00.000Z",
    seq: 2,
  };
}

const HEDGE_REF = {
  ref: "blob-hedge",
  filename: "hedge.jpg",
  mime: "image/jpeg",
  size: 4,
};
const DONE_REF = {
  ref: "blob-done",
  filename: "done.jpg",
  mime: "image/png",
  size: 2,
};

/** Replay context over a map of stored blobs (the durable store's stand-in). */
function ctxWith(blobs: GroundworkStoredBlob[]): SyncReplayContext {
  const byRef = new Map(blobs.map((blob) => [blob.ref, blob]));
  return { getBlob: (ref) => Promise.resolve(byRef.get(ref) ?? null) };
}

const NO_BLOBS = ctxWith([]);

describe("createSimulatedSyncBackend replay contract (F-042, PROP-25)", () => {
  it("accepts a create-task record under its client-minted ids, substituting photo paths", async () => {
    const backend = createSimulatedSyncBackend();
    const task = buildTask();
    const event = buildEvent();
    const result = await backend.replay(createRecord(task, event, [HEDGE_REF]), ctxWith([
      { ...HEDGE_REF, bytes: new Uint8Array([1, 2, 3, 4]) },
    ]));

    expect(result).toMatchObject({ outcome: "applied" });
    const server = backend.snapshot();
    // The client-minted ids ARE the server's ids (no reassignment).
    expect(server.tasks).toHaveLength(1);
    expect(server.tasks[0].id).toBe(task.id);
    expect(server.events.map((e) => e.id)).toEqual([event.id]);
    expect(server.tasks[0].photoRefs).toEqual([`default/${task.id}/1-hedge.jpg`]);
    // Photos are stored as metadata, never the bytes.
    expect(server.photos).toEqual([
      {
        path: `default/${task.id}/1-hedge.jpg`,
        filename: "hedge.jpg",
        mime: "image/jpeg",
        size: 4,
      },
    ]);
  });

  it("replays a photo-less create-task with the capture's empty refs", async () => {
    const backend = createSimulatedSyncBackend();
    const result = await backend.replay(createRecord(), NO_BLOBS);

    expect(result).toMatchObject({ outcome: "applied" });
    expect(backend.snapshot().tasks[0].photoRefs).toEqual([]);
  });

  it("is idempotent on re-flush: a duplicate create-task is already-applied and never rewrites the row", async () => {
    const backend = createSimulatedSyncBackend();
    const task = buildTask({ description: "Trim the hedge by villa 4" });
    const first = await backend.replay(createRecord(task), NO_BLOBS);
    expect(first).toMatchObject({ outcome: "applied" });

    // The queued payload could legitimately differ (e.g. the local task was
    // edited while offline) — the dedupe contract keeps the SERVER's row.
    const edited = buildTask({ description: "A different description" });
    const second = await backend.replay(createRecord(edited), NO_BLOBS);

    expect(second).toMatchObject({ outcome: "already-applied" });
    expect(backend.snapshot().tasks).toHaveLength(1);
    expect(backend.snapshot().tasks[0].description).toBe(
      "Trim the hedge by villa 4",
    );
    expect(backend.snapshot().events).toHaveLength(1);
  });

  it("repairs a missing created event on an idempotent create replay", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);

    // Same client-minted task id, but a created event the server never saw.
    const repaired = buildEvent({ id: "event-0002" });
    const second = await backend.replay(
      createRecord(buildTask(), repaired),
      NO_BLOBS,
    );

    expect(second).toMatchObject({ outcome: "already-applied" });
    expect(backend.snapshot().events.map((e) => e.id)).toEqual([
      "event-0001",
      "event-0002",
    ]);
  });

  it("replays a create-task then its lifecycle event in order (flush ordering)", async () => {
    const backend = createSimulatedSyncBackend();
    const task = buildTask();
    await backend.replay(createRecord(task), NO_BLOBS);
    const claim = buildEvent({ id: "event-claim", type: "claimed", payload: { ownerId: GARDENER } });
    const claimResult = await backend.replay(
      lifecycleRecord(claim, buildTask({ status: "assigned", ownerId: GARDENER })),
      NO_BLOBS,
    );

    expect(claimResult).toMatchObject({ outcome: "applied" });
    const server = backend.snapshot();
    expect(server.tasks[0].status).toBe("assigned");
    expect(server.events.map((e) => e.type)).toEqual(["created", "claimed"]);
  });

  it("refuses a lifecycle event for a task the server never saw (capture not yet synced)", async () => {
    const backend = createSimulatedSyncBackend();
    const claim = buildEvent({ id: "event-claim", type: "claimed", payload: { ownerId: GARDENER } });
    const result = await backend.replay(
      lifecycleRecord(claim, buildTask({ status: "assigned", ownerId: GARDENER })),
      NO_BLOBS,
    );

    expect(result).toEqual({
      outcome: "refused",
      message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
    });
    expect(backend.snapshot().tasks).toHaveLength(0);
    expect(backend.snapshot().events).toHaveLength(0);
  });

  it("reconciles the claim against the SERVER's own state — it never copies the client's taskAfter", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    // The queued taskAfter claims to be owned by the PM; the event's own
    // effect says the gardener claimed it — the server applies the event.
    const claim = buildEvent({ id: "event-claim", type: "claimed", payload: { ownerId: "pm@groundwork.test" } });
    const result = await backend.replay(
      lifecycleRecord(claim, buildTask({ status: "assigned", ownerId: GARDENER })),
      NO_BLOBS,
    );

    expect(result).toMatchObject({ outcome: "applied" });
    expect(backend.snapshot().tasks[0].ownerId).toBe("pm@groundwork.test");
  });

  it("applies a released event back to new and clears the owner", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    await backend.replay(
      lifecycleRecord(
        buildEvent({ id: "event-claim", type: "claimed", payload: { ownerId: GARDENER } }),
        buildTask({ status: "assigned", ownerId: GARDENER }),
      ),
      NO_BLOBS,
    );
    const release = buildEvent({
      id: "event-release",
      type: "released",
      payload: { previousOwnerId: GARDENER },
    });
    const result = await backend.replay(
      lifecycleRecord(release, buildTask({ status: "new" })),
      NO_BLOBS,
    );

    expect(result).toMatchObject({ outcome: "applied" });
    const server = backend.snapshot().tasks[0];
    expect(server.status).toBe("new");
    expect(server.ownerId).toBeUndefined();
  });

  it("applies a tagged event's team and specialty tags", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    const tag = buildEvent({
      id: "event-tag",
      type: "tagged",
      payload: { team: "gardening", specialtyTags: ["irrigation"] },
    });
    const result = await backend.replay(
      lifecycleRecord(tag, buildTask({ team: "gardening", specialtyTags: ["irrigation"] })),
      NO_BLOBS,
    );

    expect(result).toMatchObject({ outcome: "applied" });
    const server = backend.snapshot().tasks[0];
    expect(server.team).toBe("gardening");
    expect(server.specialtyTags).toEqual(["irrigation"]);
  });

  it("is idempotent on re-flush: a duplicate lifecycle event is already-applied", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    const claim = buildEvent({ id: "event-claim", type: "claimed", payload: { ownerId: GARDENER } });
    await backend.replay(
      lifecycleRecord(claim, buildTask({ status: "assigned", ownerId: GARDENER })),
      NO_BLOBS,
    );
    const second = await backend.replay(
      lifecycleRecord(claim, buildTask({ status: "assigned", ownerId: GARDENER })),
      NO_BLOBS,
    );

    expect(second).toMatchObject({ outcome: "already-applied" });
    expect(backend.snapshot().events).toHaveLength(2);
    expect(backend.snapshot().tasks[0].status).toBe("assigned");
  });

  it("refuses a double-complete with the online path's message (correct-forward)", async () => {
    const backend = createSimulatedSyncBackend();
    const task = buildTask({ status: "assigned", ownerId: GARDENER });
    await backend.replay(createRecord(task), NO_BLOBS);
    await backend.replay(
      lifecycleRecord(
        buildEvent({ id: "event-complete-1", type: "completed", payload: {} }),
        buildTask({ status: "done" }),
      ),
      NO_BLOBS,
    );
    const secondComplete = buildEvent({
      id: "event-complete-2",
      type: "completed",
      actorId: "pm@groundwork.test",
      payload: {},
    });
    const result = await backend.replay(
      lifecycleRecord(secondComplete, buildTask({ status: "done" })),
      NO_BLOBS,
    );

    expect(result).toEqual({ outcome: "refused", message: "This task is already done" });
  });

  it("refuses a re-claim of an assigned task", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    await backend.replay(
      lifecycleRecord(
        buildEvent({ id: "event-claim", type: "claimed", payload: { ownerId: GARDENER } }),
        buildTask({ status: "assigned", ownerId: GARDENER }),
      ),
      NO_BLOBS,
    );
    const otherClaim = buildEvent({
      id: "event-claim-2",
      type: "claimed",
      actorId: "other@groundwork.test",
      payload: { ownerId: "other@groundwork.test" },
    });
    const result = await backend.replay(
      lifecycleRecord(otherClaim, buildTask({ status: "assigned", ownerId: "other@groundwork.test" })),
      NO_BLOBS,
    );

    expect(result).toEqual({
      outcome: "refused",
      message: "This task is already claimed or assigned",
    });
  });

  it("refuses an assign on a done task", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(buildTask({ status: "done" })), NO_BLOBS);
    const assign = buildEvent({
      id: "event-assign",
      type: "assigned",
      payload: { ownerId: GARDENER },
    });
    const result = await backend.replay(
      lifecycleRecord(assign, buildTask({ status: "done", ownerId: GARDENER })),
      NO_BLOBS,
    );

    expect(result).toEqual({ outcome: "refused", message: "A done task cannot be assigned" });
  });

  it("refuses a release of a task that was never claimed", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    const release = buildEvent({ id: "event-release", type: "released", payload: {} });
    const result = await backend.replay(
      lifecycleRecord(release, buildTask({ status: "new" })),
      NO_BLOBS,
    );

    expect(result).toEqual({
      outcome: "refused",
      message: "Only a claimed or assigned task can be released",
    });
  });

  it("refuses a completion of a task that was never claimed or assigned", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    const complete = buildEvent({ id: "event-complete", type: "completed", payload: {} });
    const result = await backend.replay(
      lifecycleRecord(complete, buildTask({ status: "done" })),
      NO_BLOBS,
    );

    expect(result).toEqual({
      outcome: "refused",
      message: "Claim or assign the task before completing it",
    });
  });

  it("refuses an unknown event type", async () => {
    const backend = createSimulatedSyncBackend();
    await backend.replay(createRecord(), NO_BLOBS);
    // "created" is a valid event type but not a queued lifecycle transition.
    const created = buildEvent({ id: "event-created-2", type: "created" });
    const result = await backend.replay(
      lifecycleRecord(created, buildTask()),
      NO_BLOBS,
    );

    expect(result).toEqual({ outcome: "refused", message: "Unknown event type" });
  });

  it("fails a create-task whose queued photo bytes are missing", async () => {
    const backend = createSimulatedSyncBackend();
    const result = await backend.replay(createRecord(undefined, undefined, [HEDGE_REF]), NO_BLOBS);

    expect(result).toEqual({
      outcome: "failed",
      message: "Queued photo bytes are missing",
    });
    expect(backend.snapshot().tasks).toHaveLength(0);
    expect(backend.snapshot().events).toHaveLength(0);
    expect(backend.snapshot().photos).toHaveLength(0);
  });

  it("fails a completed event whose queued photo bytes are missing (the server state is untouched)", async () => {
    const backend = createSimulatedSyncBackend();
    const task = buildTask({ status: "assigned", ownerId: GARDENER });
    await backend.replay(createRecord(task), NO_BLOBS);
    const complete = buildEvent({ id: "event-complete", type: "completed", payload: {} });
    const result = await backend.replay(
      lifecycleRecord(complete, buildTask({ status: "done" }), [DONE_REF]),
      NO_BLOBS,
    );

    expect(result).toEqual({
      outcome: "failed",
      message: "Queued photo bytes are missing",
    });
    expect(backend.snapshot().tasks[0].status).toBe("assigned");
    expect(backend.snapshot().events.map((e) => e.type)).toEqual(["created"]);
  });

  it("uploads completion photos under the done/ path and substitutes the refs on the event", async () => {
    const backend = createSimulatedSyncBackend();
    const task = buildTask({ status: "assigned", ownerId: GARDENER });
    await backend.replay(createRecord(task), NO_BLOBS);
    const complete = buildEvent({
      id: "event-complete",
      type: "completed",
      payload: { note: "Hedge trimmed" },
    });
    const result = await backend.replay(
      lifecycleRecord(complete, buildTask({ status: "done" }), [DONE_REF]),
      ctxWith([{ ...DONE_REF, bytes: new Uint8Array([5, 6]) }]),
    );

    expect(result).toMatchObject({ outcome: "applied" });
    const server = backend.snapshot();
    expect(server.tasks[0].status).toBe("done");
    expect(server.photos).toEqual([
      {
        path: `default/${task.id}/done/1-done.jpg`,
        filename: "done.jpg",
        mime: "image/png",
        size: 2,
      },
    ]);
    const storedEvent = result.outcome === "applied" ? result.event : undefined;
    expect(storedEvent?.payload.photoRefs).toEqual([`default/${task.id}/done/1-done.jpg`]);
  });

  it("refuses photo-attach records (no F-033 flow enqueues them)", async () => {
    const backend = createSimulatedSyncBackend();
    const record: GroundworkOutboxRecord = {
      ...lifecycleRecord(buildEvent(), buildTask()),
      kind: "photo-attach",
      payload: { taskId: "task-0001", index: 0 },
    };
    const result = await backend.replay(record, NO_BLOBS);

    expect(result).toEqual({
      outcome: "refused",
      message: "photo-attach records have no replay flow",
    });
  });

  it("refuses an unknown outbox record shape (never applied, never crashes)", async () => {
    const backend = createSimulatedSyncBackend();
    const record = {
      ...createRecord(),
      kind: "lifecycle-event",
      payload: { taskId: "task-0001" },
    } as unknown as GroundworkOutboxRecord;
    const result = await backend.replay(record, NO_BLOBS);

    expect(result).toEqual({ outcome: "refused", message: "Unknown outbox record shape" });
  });
});

describe("simulated backend refusal recording through the sync engine (F-042)", () => {
  it("a refused replay is recorded on the outbox record and never retried", async () => {
    const store: OfflineStore = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store);
    const backend: SyncBackend = createSimulatedSyncBackend();
    const connectivity: GroundworkManualConnectivity = createManualConnectivity(true);
    const engine = createSyncEngine(store, outbox, backend, connectivity, {
      autoTriggers: false,
    });

    await outbox.enqueue({ kind: "create-task", payload: createRecord().payload });
    // A lifecycle event for a task the server never saw (the capture above
    // is for a different task) — replay is refused, and the refusal is
    // recorded on the resolved record.
    await outbox.enqueue({
      kind: "lifecycle-event",
      payload: lifecycleRecord(
        buildEvent({ id: "event-orphan", taskId: "task-unknown", type: "claimed", payload: { ownerId: GARDENER } }),
        buildTask({ id: "task-unknown", status: "assigned", ownerId: GARDENER }),
      ).payload,
    });

    const result = await engine.flush();

    expect(result).toEqual({ ran: true, synced: 1, refused: 1, failed: 0, deferred: 0 });
    const records = await store.listOutboxRecords();
    const refused = records.find((record) => record.state === "refused");
    expect(refused).toBeDefined();
    expect(refused?.lastError).toBe(TASK_LIFECYCLE_MESSAGES.taskNotFound);
    expect(refused?.attempts).toBe(1);
    // A second pass never re-replays the refused record.
    expect(await engine.flush()).toEqual({
      ran: true,
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
  });

  it("re-flushing after a full drain replays nothing (idempotent no-op)", async () => {
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store);
    const backend = createSimulatedSyncBackend();
    const connectivity = createManualConnectivity(true);
    const engine = createSyncEngine(store, outbox, backend, connectivity, {
      autoTriggers: false,
    });
    await outbox.enqueue({ kind: "create-task", payload: createRecord().payload });
    const first = await engine.flush();
    expect(first.synced).toBe(1);

    const second = await engine.flush();

    expect(second).toEqual({ ran: true, synced: 0, refused: 0, failed: 0, deferred: 0 });
    expect(backend.snapshot().events).toHaveLength(1);
  });
});
