import { describe, expect, it, vi } from "vitest";
import type {
  GroundworkLifecycleEventOutboxPayload,
  GroundworkOutboxRecord,
  GroundworkStoredBlob,
  GroundworkTask,
  GroundworkTaskEvent,
} from "./types";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
  mintClientId,
} from "./offline";
import {
  SYNC_BACKOFF_MAX_MS,
  SYNC_MAX_AUTO_ATTEMPTS,
  createSyncEngine,
  syncBackoffMs,
} from "./sync";
import type { SyncBackend, SyncReplayResult, SyncFocusTarget } from "./sync";
import { createSimulatedSyncBackend } from "./sim-backend";

/**
 * F-035 unit suites: the sync engine's flush semantics (ordering,
 * idempotency, refusal recording, backoff, poison parking, triggers) and the
 * stub's simulated backend contract (dedupe, transition validation, photo
 * paths). Blobs are asserted by size/mime metadata only (text-only working
 * agreement — never pixels).
 */

/** A controllable clock for backoff/createdAt determinism. */
function testClock() {
  let nowMs = 1_700_000_000_000;
  return {
    now: () => new Date(nowMs).toISOString(),
    advanceMs: (ms: number) => {
      nowMs += ms;
    },
    currentMs: () => nowMs,
  };
}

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

function buildEvent(
  overrides: Partial<GroundworkTaskEvent> = {},
): GroundworkTaskEvent {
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

/** A backend that records every replay and answers from a script. */
function scriptedBackend(script: Record<string, SyncReplayResult> = {}) {
  const replays: GroundworkOutboxRecord[] = [];
  const backend: SyncBackend = {
    async replay(record) {
      replays.push(structuredClone(record));
      return script[record.id] ?? { outcome: "applied" };
    },
  };
  return { backend, replays };
}

interface Clock {
  now: () => string;
  advanceMs: (ms: number) => void;
  currentMs: () => number;
}

/** A fresh store + queue + scripted backend sharing the test clock. */
async function seedViaQueue(
  clock: Clock,
  script: Record<string, SyncReplayResult> = {},
) {
  const store = createInMemoryOfflineStore();
  const outbox = createOutboxQueue(store, { now: clock.now });
  const { backend, replays } = scriptedBackend(script);
  return { store, outbox, backend, replays };
}

/** A fake focus target capturing the listener (the app-focus trigger). */
function fakeFocusTarget(): SyncFocusTarget & { fire(): void } {
  let listener: (() => void) | null = null;
  return {
    addEventListener(_type, listener_) {
      listener = listener_;
    },
    removeEventListener() {
      listener = null;
    },
    fire() {
      listener?.();
    },
  };
}

describe("sync engine flush (F-035)", () => {
  it("replays pending records in createdAt order (capture before its transitions)", async () => {
    const clock = testClock();
    const { store, outbox, backend, replays } = await seedViaQueue(clock);
    const task = buildTask();
    const first = await outbox.enqueue({
      kind: "create-task",
      payload: { task, createdEvent: buildEvent() },
    });
    clock.advanceMs(5);
    const second = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-0002", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...task, status: "assigned", ownerId: GARDENER },
      } satisfies GroundworkLifecycleEventOutboxPayload,
    });
    expect(first.createdAt < second.createdAt).toBe(true);
    const connectivity = createManualConnectivity(true);
    const engine = createSyncEngine(store, outbox, backend, connectivity, { now: clock.now });

    const result = await engine.flush();

    expect(result).toEqual({ ran: true, synced: 2, refused: 0, failed: 0, deferred: 0 });
    expect(replays.map((record) => record.id)).toEqual([first.id, second.id]);
    const records = await store.listOutboxRecords();
    expect(records.every((record) => record.state === "synced")).toBe(true);
  });

  it("flushing twice with no new writes is a no-op (idempotency)", async () => {
    const clock = testClock();
    const { store, outbox, backend, replays } = await seedViaQueue(clock);
    await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const connectivity = createManualConnectivity(true);
    const engine = createSyncEngine(store, outbox, backend, connectivity, { now: clock.now });
    await engine.flush();

    const second = await engine.flush();

    expect(second).toEqual({ ran: true, synced: 0, refused: 0, failed: 0, deferred: 0 });
    expect(replays).toHaveLength(1);
  });

  it("an offline flush does not run at all", async () => {
    const clock = testClock();
    const { store, outbox, backend, replays } = await seedViaQueue(clock);
    await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const connectivity = createManualConnectivity(false);
    const engine = createSyncEngine(store, outbox, backend, connectivity, { now: clock.now });

    await expect(engine.flush()).resolves.toEqual({
      ran: false,
      skippedReason: "offline",
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect(replays).toHaveLength(0);
  });

  it("treats already-applied dedupe as success and marks the record synced", async () => {
    const clock = testClock();
    const { store, outbox } = await seedViaQueue(clock);
    const record = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const { backend, replays } = scriptedBackend({
      [record.id]: { outcome: "already-applied" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now },
    );

    await expect(engine.flush()).resolves.toEqual({
      ran: true,
      synced: 1,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect(replays).toHaveLength(1);
    expect((await store.getOutboxRecord(record.id))?.state).toBe("synced");
  });

  it("records a refusal on the record (never deleted, never retried) while the local history keeps the attempt", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const task = buildTask();
    const event = buildEvent({
      id: "event-0002",
      type: "completed",
      payload: { photoRefs: [] },
    });
    // The offline path already applied the event locally (§7.9) — the flush
    // must not roll it back when the server refuses.
    await store.putTask(task);
    await store.putTaskEvent(event);
    const record = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: { event, taskAfter: { ...task, status: "done" } },
    });
    const { backend, replays } = scriptedBackend({
      [record.id]: { outcome: "refused", message: "This task is already done" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now },
    );

    const result = await engine.flush();

    expect(result).toEqual({ ran: true, synced: 0, refused: 1, failed: 0, deferred: 0 });
    const stored = await store.getOutboxRecord(record.id);
    expect(stored).toMatchObject({
      state: "refused",
      attempts: 1,
      lastError: "This task is already done",
    });
    expect(stored?.lastAttemptAt).toBe(clock.now());
    // Correct-forward: a second flush never replays a refused record.
    await expect(engine.flush()).resolves.toEqual({
      ran: true,
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect(replays).toHaveLength(1);
    // The local history keeps the refused attempt visible (task detail).
    const history = await store.listTaskEvents();
    expect(history.map((record) => record.event.id)).toEqual(["event-0002"]);
  });

  it("defers a failed record until its capped backoff elapses, then retries", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const enqueued = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const scripted = scriptedBackend({
      [enqueued.id]: { outcome: "failed", message: "Network unreachable" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      scripted.backend,
      createManualConnectivity(true),
      { now: clock.now },
    );

    // First pass: the attempt fails, the backoff anchor is stamped.
    const first = await engine.flush();
    expect(first).toEqual({ ran: true, synced: 0, refused: 0, failed: 1, deferred: 0 });
    expect((await store.getOutboxRecord(enqueued.id))?.lastAttemptAt).toBe(clock.now());
    // Second pass immediately: still inside the backoff — deferred.
    const second = await engine.flush();
    expect(second).toEqual({ ran: true, synced: 0, refused: 0, failed: 0, deferred: 1 });
    expect(scripted.replays).toHaveLength(1);
    // Advance one millisecond past the 1s backoff: the record retries.
    clock.advanceMs(syncBackoffMs(1) + 1);
    const third = await engine.flush();
    expect(third).toEqual({ ran: true, synced: 0, refused: 0, failed: 1, deferred: 0 });
    expect(scripted.replays).toHaveLength(2);
  });

  it("grows the backoff exponentially and caps it", () => {
    expect(syncBackoffMs(0)).toBe(0);
    expect(syncBackoffMs(1)).toBe(1000);
    expect(syncBackoffMs(2)).toBe(2000);
    expect(syncBackoffMs(3)).toBe(4000);
    expect(syncBackoffMs(20)).toBe(SYNC_BACKOFF_MAX_MS);
  });

  it("parks a poisoned record after N consecutive failures: auto-flush skips it, the manual hook retries it", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const enqueued = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const scripted = scriptedBackend({
      [enqueued.id]: { outcome: "failed", message: "Server 500" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      scripted.backend,
      createManualConnectivity(true),
      { now: clock.now },
    );
    // Burn the retry budget with forced passes (force ignores the backoff).
    for (let attempt = 0; attempt < SYNC_MAX_AUTO_ATTEMPTS; attempt += 1) {
      clock.advanceMs(SYNC_BACKOFF_MAX_MS);
      await engine.flush({ force: true });
    }
    const poisoned = await store.getOutboxRecord(enqueued.id);
    expect(poisoned).toMatchObject({ state: "failed", attempts: SYNC_MAX_AUTO_ATTEMPTS });
    // Auto-flush now defers it — no more attempts, no infinite loop.
    clock.advanceMs(SYNC_BACKOFF_MAX_MS);
    const auto = await engine.flush();
    expect(auto).toEqual({ ran: true, synced: 0, refused: 0, failed: 0, deferred: 1 });
    expect(scripted.replays).toHaveLength(SYNC_MAX_AUTO_ATTEMPTS);
    // The manual hook (force) still makes exactly one more attempt.
    clock.advanceMs(SYNC_BACKOFF_MAX_MS);
    await engine.flush({ force: true });
    expect(scripted.replays).toHaveLength(SYNC_MAX_AUTO_ATTEMPTS + 1);
  });

  it("defers a transition whose capture failed this pass (no not-found cascade)", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const task = buildTask();
    const capture = await outbox.enqueue({
      kind: "create-task",
      payload: { task, createdEvent: buildEvent() },
    });
    const transition = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-0002", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...task, status: "assigned", ownerId: GARDENER },
      },
    });
    const scripted = scriptedBackend({
      [capture.id]: { outcome: "failed", message: "Network unreachable" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      scripted.backend,
      createManualConnectivity(true),
      { now: clock.now },
    );

    const result = await engine.flush();

    expect(result).toEqual({ ran: true, synced: 0, refused: 0, failed: 1, deferred: 1 });
    expect(scripted.replays.map((record) => record.id)).toEqual([capture.id]);
    expect((await store.getOutboxRecord(transition.id))?.state).toBe("pending");
  });

  it("flushes on a connectivity return and on app focus (auto triggers)", async () => {
    const clock = testClock();
    const { store, outbox } = await seedViaQueue(clock);
    const enqueued = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const scripted = scriptedBackend();
    const connectivity = createManualConnectivity(false);
    const focus = fakeFocusTarget();
    const engine = createSyncEngine(store, outbox, scripted.backend, connectivity, {
      now: clock.now,
      focusTarget: focus,
    });
    engine.start();

    // Reconnect triggers a flush…
    connectivity.setOnline(true);
    await vi.waitFor(() => expect(scripted.replays).toHaveLength(1));
    // …and so does an app-focus event (while online).
    await store.putOutboxRecord({
      ...enqueued,
      id: mintClientId("outbox"),
      state: "pending",
    });
    focus.fire();
    await vi.waitFor(() => expect(scripted.replays).toHaveLength(2));
    engine.stop();
  });

  it("skips a pass while one is already running (no concurrent drains)", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    let releaseReplay!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    const backend: SyncBackend = {
      async replay() {
        await gate;
        return { outcome: "applied" };
      },
    };
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now },
    );
    const inFlight = engine.flush();
    await expect(engine.flush()).resolves.toEqual({
      ran: false,
      skippedReason: "already-running",
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    releaseReplay();
    await expect(inFlight).resolves.toEqual({
      ran: true,
      synced: 1,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
  });

  it("agrees the local and server read models after a flush (sim backend, AC1)", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const task = buildTask();
    await outbox.enqueue({
      kind: "create-task",
      payload: { task, createdEvent: buildEvent() },
    });
    await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-0002", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...task, status: "assigned", ownerId: GARDENER },
      },
    });
    const sim = createSimulatedSyncBackend();
    const engine = createSyncEngine(store, outbox, sim, createManualConnectivity(true), {
      now: clock.now,
      // An adapter's convergence hook: successful replays land in the
      // local read model too.
      applyLocal: async (task, event) => {
        await store.putTask(task);
        await store.putTaskEvent(event);
      },
    });

    await engine.flush();

    const server = sim.snapshot();
    expect(server.tasks.map((t) => [t.id, t.status])).toEqual([
      ["task-0001", "assigned"],
    ]);
    expect(server.events.map((e) => e.id)).toEqual(["event-0001", "event-0002"]);
    const local = await store.listTasks();
    expect(local.map((record) => [record.task.id, record.task.status])).toEqual(
      server.tasks.map((t) => [t.id, t.status]),
    );
  });

  it("isolates a throwing replay to its own record: the pass continues, others sync", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const first = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask({ id: "task-0001" }), createdEvent: buildEvent() },
    });
    clock.advanceMs(5);
    const second = await outbox.enqueue({
      kind: "create-task",
      payload: {
        task: buildTask({ id: "task-0002" }),
        createdEvent: buildEvent({ id: "event-0002", taskId: "task-0002" }),
      },
    });
    const replays: string[] = [];
    const backend: SyncBackend = {
      async replay(record) {
        replays.push(record.id);
        if (record.id === first.id) throw new Error("blob store exploded");
        return { outcome: "applied" };
      },
    };
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now },
    );

    const result = await engine.flush();

    expect(result).toEqual({
      ran: true,
      synced: 1,
      refused: 0,
      failed: 1,
      deferred: 0,
    });
    // The pass continued past the throwing record: the second still replayed.
    expect(replays).toEqual([first.id, second.id]);
    const records = await store.listOutboxRecords();
    expect(records.find((r) => r.id === first.id)).toMatchObject({
      state: "failed",
      attempts: 1,
      lastError: "blob store exploded",
    });
    expect(records.find((r) => r.id === second.id)).toMatchObject({
      state: "synced",
    });
  });
});

describe("simulated sync backend (F-035, stub mode)", () => {
  function recordFrom(
    overrides: Partial<GroundworkOutboxRecord> &
      Pick<GroundworkOutboxRecord, "kind" | "payload">,
  ): GroundworkOutboxRecord {
    return {
      id: mintClientId("outbox"),
      state: "pending",
      attempts: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      seq: 1,
      ...overrides,
    };
  }

  function ctxWithBlobs(blobs: GroundworkStoredBlob[]) {
    const byRef = new Map(blobs.map((blob) => [blob.ref, blob]));
    return {
      getBlob: async (ref: string) => byRef.get(ref) ?? null,
    };
  }

  it("applies a photo capture: task row, created event, and the photo under the deterministic path", async () => {
    const sim = createSimulatedSyncBackend();
    const task = buildTask({ photoRefs: ["photo-blob-1"] });
    const record = recordFrom({
      kind: "create-task",
      payload: { task, createdEvent: buildEvent() },
      blobRefs: [
        { ref: "photo-blob-1", filename: "hedge.jpg", mime: "image/jpeg", size: 4 },
      ],
    });
    const ctx = ctxWithBlobs([
      {
        ref: "photo-blob-1",
        bytes: new Uint8Array([1, 2, 3, 4]),
        filename: "hedge.jpg",
        mime: "image/jpeg",
        size: 4,
      },
    ]);

    const result = await sim.replay(record, ctx);

    expect(result).toMatchObject({ outcome: "applied" });
    if (result.outcome !== "refused" && result.outcome !== "failed" && result.task) {
      expect(result.task.photoRefs).toEqual(["default/task-0001/1-hedge.jpg"]);
    }
    const snapshot = sim.snapshot();
    expect(snapshot.tasks.map((t) => t.id)).toEqual(["task-0001"]);
    expect(snapshot.events.map((e) => e.type)).toEqual(["created"]);
    // Metadata only — the simulated object store never holds pixels.
    expect(snapshot.photos).toEqual([
      { path: "default/task-0001/1-hedge.jpg", filename: "hedge.jpg", mime: "image/jpeg", size: 4 },
    ]);
  });

  it("dedupes a replayed capture on the client-minted task id (already-applied, row untouched)", async () => {
    const sim = createSimulatedSyncBackend();
    const record = recordFrom({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const ctx = ctxWithBlobs([]);
    await sim.replay(record, ctx);
    const mutated = recordFrom({
      kind: "create-task",
      payload: {
        task: buildTask({ description: "Rewritten" }),
        createdEvent: buildEvent(),
      },
    });

    const result = await sim.replay(mutated, ctx);

    expect(result).toMatchObject({ outcome: "already-applied" });
    expect(sim.snapshot().tasks[0].description).toBe("Trim the hedge by villa 4");
  });

  it("refuses a transition for a task the server never saw (not-found)", async () => {
    const sim = createSimulatedSyncBackend();
    const record = recordFrom({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-0002", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: buildTask({ status: "assigned", ownerId: GARDENER }),
      },
    });

    await expect(sim.replay(record, ctxWithBlobs([]))).resolves.toEqual({
      outcome: "refused",
      message: "No task found for this id",
    });
  });

  it("refuses a double-complete after reconnect with the online path's message", async () => {
    const sim = createSimulatedSyncBackend();
    const ctx = ctxWithBlobs([]);
    await sim.replay(
      recordFrom({
        kind: "create-task",
        payload: {
          task: buildTask({ status: "assigned", ownerId: GARDENER }),
          createdEvent: buildEvent(),
        },
      }),
      ctx,
    );
    await sim.replay(
      recordFrom({
        kind: "lifecycle-event",
        payload: {
          event: buildEvent({ id: "event-0002", type: "completed", payload: { photoRefs: [] } }),
          taskAfter: buildTask({ status: "done", ownerId: GARDENER }),
        },
      }),
      ctx,
    );

    const refused = await sim.replay(
      recordFrom({
        kind: "lifecycle-event",
        payload: {
          event: buildEvent({ id: "event-0003", type: "completed", payload: { photoRefs: [] } }),
          taskAfter: buildTask({ status: "done", ownerId: GARDENER }),
        },
      }),
      ctx,
    );

    expect(refused).toEqual({ outcome: "refused", message: "This task is already done" });
    // Correct-forward: the refused event is recorded nowhere — the server
    // keeps exactly the applied history.
    expect(sim.snapshot().events.map((e) => e.id)).toEqual([
      "event-0001",
      "event-0002",
    ]);
  });

  it("applies a completion's photos under the done/ paths and substitutes the refs", async () => {
    const sim = createSimulatedSyncBackend();
    const ctx = ctxWithBlobs([
      {
        ref: "photo-blob-2",
        bytes: new Uint8Array([5, 6]),
        filename: "done.jpg",
        mime: "image/png",
        size: 2,
      },
    ]);
    await sim.replay(
      recordFrom({
        kind: "create-task",
        payload: {
          task: buildTask({ status: "assigned", ownerId: GARDENER }),
          createdEvent: buildEvent(),
        },
      }),
      ctx,
    );

    const result = await sim.replay(
      recordFrom({
        kind: "lifecycle-event",
        payload: {
          event: buildEvent({
            id: "event-0002",
            type: "completed",
            payload: { photoRefs: ["photo-blob-2"] },
          }),
          taskAfter: buildTask({ status: "done", ownerId: GARDENER }),
        },
        blobRefs: [
          { ref: "photo-blob-2", filename: "done.jpg", mime: "image/png", size: 2 },
        ],
      }),
      ctx,
    );

    expect(result).toMatchObject({ outcome: "applied" });
    if (result.outcome !== "refused" && result.outcome !== "failed" && result.event) {
      expect(result.event.payload.photoRefs).toEqual([
        "default/task-0001/done/1-done.jpg",
      ]);
    }
    expect(sim.snapshot().photos).toEqual([
      { path: "default/task-0001/done/1-done.jpg", filename: "done.jpg", mime: "image/png", size: 2 },
    ]);
    expect(sim.snapshot().tasks[0].status).toBe("done");
  });

  it("reports a transient failure when the queued photo bytes are missing", async () => {
    const sim = createSimulatedSyncBackend();
    const record = recordFrom({
      kind: "create-task",
      payload: { task: buildTask({ photoRefs: ["photo-blob-1"] }), createdEvent: buildEvent() },
      blobRefs: [
        { ref: "photo-blob-1", filename: "hedge.jpg", mime: "image/jpeg", size: 4 },
      ],
    });

    await expect(sim.replay(record, ctxWithBlobs([]))).resolves.toEqual({
      outcome: "failed",
      message: "Queued photo bytes are missing",
    });
    expect(sim.snapshot().tasks).toHaveLength(0);
  });
});
