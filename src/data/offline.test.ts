import { describe, expect, it } from "vitest";
import type {
  GroundworkCreateTaskOutboxPayload,
  GroundworkOutboxRecord,
  GroundworkTask,
  GroundworkTaskEvent,
} from "./types";
import {
  createInMemoryOfflineState,
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
  createDefaultOfflineStore,
  mintClientId,
} from "./offline";

/** A minimal valid task for store round-trips. */
function task(id: string, overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id,
    villageKey: "default",
    description: `Task ${id}`,
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: "2026-12-02T09:00:00.000Z",
    ...overrides,
  };
}

/** A minimal valid event for store round-trips. */
function event(id: string, taskId: string): GroundworkTaskEvent {
  return {
    id,
    taskId,
    type: "created",
    actorId: "gardener@groundwork.test",
    at: "2026-12-02T09:00:00.000Z",
    payload: { description: `Task ${taskId}` },
  };
}

describe("client-minted ids (F-033 deliverable 2)", () => {
  it("mints unique ids that are safe to embed in outbox payloads", () => {
    const ids = new Set(Array.from({ length: 50 }, () => mintClientId("outbox")));
    expect(ids.size).toBe(50);
  });
});

describe("manual connectivity (F-033 deliverable 4)", () => {
  it("starts at the injected state and changes only on setOnline", () => {
    const connectivity = createManualConnectivity(false);
    expect(connectivity.online).toBe(false);
    const seen: boolean[] = [];
    const unsubscribe = connectivity.onChange((online) => seen.push(online));
    connectivity.setOnline(false); // no transition — no notification
    connectivity.setOnline(true);
    connectivity.setOnline(true); // no transition — no notification
    expect(connectivity.online).toBe(true);
    expect(seen).toEqual([true]);
    unsubscribe();
    connectivity.setOnline(false);
    expect(seen).toEqual([true]);
  });

  it("notifies every listener on a transition", () => {
    const connectivity = createManualConnectivity(true);
    const first: boolean[] = [];
    const second: boolean[] = [];
    connectivity.onChange((online) => first.push(online));
    connectivity.onChange((online) => second.push(online));
    connectivity.setOnline(false);
    expect(first).toEqual([false]);
    expect(second).toEqual([false]);
  });
});

describe("in-memory offline store (F-033 deliverable 1)", () => {
  it("round-trips outbox records with seq-ascending list order", async () => {
    const store = createInMemoryOfflineStore();
    const first = await store.putOutboxRecord({
      id: "outbox-a",
      kind: "create-task",
      payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
      state: "pending",
      attempts: 0,
      createdAt: "2026-12-02T09:00:00.000Z",
      seq: 0,
    });
    const second = await store.putOutboxRecord({
      id: "outbox-b",
      kind: "lifecycle-event",
      payload: {
        event: event("event-2", "task-1"),
        taskAfter: task("task-1", { status: "assigned" }),
      },
      state: "pending",
      attempts: 0,
      createdAt: "2026-12-02T09:00:01.000Z",
      seq: 0,
    });
    expect(first.seq).toBeLessThan(second.seq);
    const listed = await store.listOutboxRecords();
    expect(listed.map((record) => record.id)).toEqual(["outbox-a", "outbox-b"]);
    await expect(store.getOutboxRecord("outbox-a")).resolves.toEqual(first);
    await expect(store.getOutboxRecord("missing")).resolves.toBeNull();
  });

  it("keeps a record's seq on re-put (state transitions rewrite in place)", async () => {
    const store = createInMemoryOfflineStore();
    const enqueued = await store.putOutboxRecord({
      id: "outbox-a",
      kind: "create-task",
      payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
      state: "pending",
      attempts: 0,
      createdAt: "2026-12-02T09:00:00.000Z",
      seq: 0,
    });
    const failed = await store.putOutboxRecord({
      ...enqueued,
      state: "failed",
      attempts: 1,
      lastError: "boom",
    });
    expect(failed.seq).toBe(enqueued.seq);
    expect(failed.state).toBe("failed");
    expect(await store.listOutboxRecords()).toHaveLength(1);
  });

  it("upserts read-model tasks and events by id, creation seq preserved", async () => {
    const store = createInMemoryOfflineStore();
    const stored = await store.putTask(task("task-1"));
    const updated = await store.putTask(task("task-1", { status: "assigned" }));
    expect(updated.seq).toBe(stored.seq);
    expect(updated.task.status).toBe("assigned");
    expect(await store.listTasks()).toHaveLength(1);
    await store.putTaskEvent(event("event-1", "task-1"));
    await store.putTaskEvent(event("event-2", "task-1"));
    const events = await store.listTaskEvents();
    expect(events.map((record) => record.event.id)).toEqual([
      "event-1",
      "event-2",
    ]);
  });

  it("stores blobs by ref with size/mime metadata (never pixel assertions)", async () => {
    const store = createInMemoryOfflineStore();
    const blobRef = await store.putBlob("photo-1", new Uint8Array([1, 2, 3, 4]), {
      filename: "hedge.jpg",
      mime: "image/jpeg",
    });
    expect(blobRef).toEqual({
      ref: "photo-1",
      filename: "hedge.jpg",
      mime: "image/jpeg",
      size: 4,
    });
    await expect(store.getBlobMeta("photo-1")).resolves.toEqual(blobRef);
    await expect(store.getBlobMeta("missing")).resolves.toBeNull();
    const blob = await store.getBlob("photo-1");
    expect(blob?.bytes.length).toBe(4);
    expect(blob?.mime).toBe("image/jpeg");
  });

  it("hands out fresh copies — callers can never mutate the store's state", async () => {
    const store = createInMemoryOfflineStore();
    const record: GroundworkOutboxRecord = {
      id: "outbox-a",
      kind: "create-task",
      payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
      state: "pending",
      attempts: 0,
      createdAt: "2026-12-02T09:00:00.000Z",
      seq: 0,
    };
    const stored = await store.putOutboxRecord(record);
    // A caller mutates what it was handed — the store must be unaffected.
    const leaked = stored.payload as GroundworkCreateTaskOutboxPayload;
    leaked.task.description = "mutated";
    stored.state = "synced";
    const reread = await store.getOutboxRecord("outbox-a");
    expect(reread?.state).toBe("pending");
    expect(
      (reread?.payload as GroundworkCreateTaskOutboxPayload).task.description,
    ).toBe("Task task-1");
  });

  it("a shared state simulates a reload: everything written through one instance is read back through another", async () => {
    const shared = createInMemoryOfflineState();
    const firstBoot = createInMemoryOfflineStore(shared);
    await firstBoot.putTask(task("task-1"));
    await firstBoot.putTaskEvent(event("event-1", "task-1"));
    await firstBoot.putOutboxRecord({
      id: "outbox-a",
      kind: "create-task",
      payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
      state: "pending",
      attempts: 0,
      createdAt: "2026-12-02T09:00:00.000Z",
      seq: 0,
    });
    await firstBoot.putBlob("photo-1", new Uint8Array([9]), {
      filename: "a.jpg",
      mime: "image/jpeg",
    });
    // "Reload": a fresh store instance over the same durable state.
    const secondBoot = createInMemoryOfflineStore(shared);
    await expect(secondBoot.listTasks()).resolves.toHaveLength(1);
    await expect(secondBoot.listTaskEvents()).resolves.toHaveLength(1);
    await expect(secondBoot.listOutboxRecords()).resolves.toHaveLength(1);
    await expect(secondBoot.getBlobMeta("photo-1")).resolves.toMatchObject({
      mime: "image/jpeg",
      size: 1,
    });
  });
});

describe("default offline store (F-033)", () => {
  it("provides a working store where IndexedDB is absent (node tests)", async () => {
    const store = createDefaultOfflineStore();
    const stored = await store.putTask(task("task-1"));
    expect(stored.seq).toBeGreaterThan(0);
    await expect(store.listTasks()).resolves.toEqual([stored]);
  });
});

describe("outbox queue (F-033 deliverables 1 and 5)", () => {
  it("enqueues pending records in order and marks state transitions", async () => {
    const queue = createOutboxQueue(createInMemoryOfflineStore(), {
      now: () => "2026-12-02T09:00:00.000Z",
    });
    const first = await queue.enqueue({
      kind: "create-task",
      payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
    });
    const second = await queue.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: event("event-2", "task-1"),
        taskAfter: task("task-1", { status: "assigned" }),
      },
    });
    expect(first.state).toBe("pending");
    expect(first.attempts).toBe(0);
    expect(first.createdAt).toBe("2026-12-02T09:00:00.000Z");
    expect(first.seq).toBeLessThan(second.seq);
    // pending → failed: attempts increment, the error is kept.
    const failed = await queue.markFailed(first.id, "network down");
    expect(failed).toMatchObject({
      state: "failed",
      attempts: 1,
      lastError: "network down",
    });
    // failed → synced (a later flush succeeds, F-035).
    const synced = await queue.markSynced(first.id);
    expect(synced).toMatchObject({ state: "synced", attempts: 1 });
    // Unknown ids mark nothing.
    await expect(queue.markFailed("missing", "x")).resolves.toBeNull();
    await expect(queue.markSynced("missing")).resolves.toBeNull();
  });

  it("reports the task ids referenced by locally-authoritative records", async () => {
    const queue = createOutboxQueue(createInMemoryOfflineStore());
    const record = await queue.enqueue({
      kind: "create-task",
      payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
    });
    await queue.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: event("event-2", "task-2"),
        taskAfter: task("task-2", { status: "assigned" }),
      },
    });
    await queue.enqueue({
      kind: "photo-attach",
      payload: { taskId: "task-3", index: 0 },
    });
    await queue.markSynced(record.id);
    // Default: pending + failed are locally authoritative; synced are not.
    await expect(queue.referencedTaskIds()).resolves.toEqual(
      new Set(["task-2", "task-3"]),
    );
    await expect(queue.referencedTaskIds(["pending", "failed", "synced"]))
      .resolves.toEqual(new Set(["task-1", "task-2", "task-3"]));
  });
});
