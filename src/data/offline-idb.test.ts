import { describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import type {
  GroundworkOutboxRecord,
  GroundworkTask,
  GroundworkTaskEvent,
} from "./types";
import {
  OFFLINE_DB_NAME,
  createDefaultOfflineStore,
  createIndexedDbOfflineStore,
  createDefaultConnectivity,
  createOutboxQueue,
} from "./offline";

/**
 * F-033 tester additions (gv-tester): the PRODUCTION IndexedDB store.
 * The builder's suites exercise the in-memory implementation; the IndexedDB
 * implementation — the store the app actually runs on — had no automated
 * coverage at all (build report "honest gap" 2). These suites execute the
 * real `createIndexedDbOfflineStore` code (open/upgrade, put-semantics seq
 * handling, list ordering, blob round-trips, copy-out isolation) under node
 * via fake-indexeddb's injectable IDBFactory, plus the window event wiring
 * of `createDefaultConnectivity` with a stubbed window (node env — no jsdom
 * pragma, per the F-029 environment guard). Blobs are asserted by size/mime
 * metadata and byte LENGTH only — never pixels (text-only agreement).
 */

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

function outboxRecord(
  id: string,
  overrides: Partial<GroundworkOutboxRecord> = {},
): GroundworkOutboxRecord {
  return {
    id,
    kind: "create-task",
    payload: { task: task("task-1"), createdEvent: event("event-1", "task-1") },
    state: "pending",
    attempts: 0,
    createdAt: "2026-12-02T09:00:00.000Z",
    seq: 0,
    ...overrides,
  };
}

/** Opens the named database raw (no upgrade) to inspect its object stores. */
function openRaw(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

describe("IndexedDB offline store (F-033 deliverable 1 — production path)", () => {
  it("opens the database with all four durable object stores on first use", async () => {
    const factory = new IDBFactory();
    const store = createIndexedDbOfflineStore({ idbFactory: factory });
    await store.putTask(task("task-1"));
    const db = await openRaw(factory, OFFLINE_DB_NAME);
    for (const storeName of ["outbox", "tasks", "task_events", "blobs"]) {
      expect(db.objectStoreNames.contains(storeName)).toBe(true);
    }
    expect(db.objectStoreNames.length).toBe(4);
    db.close();
  });

  it("assigns ascending seqs on put and preserves them on re-put (outbox)", async () => {
    const store = createIndexedDbOfflineStore({ idbFactory: new IDBFactory() });
    const first = await store.putOutboxRecord(outboxRecord("outbox-a"));
    const second = await store.putOutboxRecord(outboxRecord("outbox-b"));
    expect(second.seq).toBeGreaterThan(first.seq);
    const rewritten = await store.putOutboxRecord({
      ...first,
      state: "failed",
      attempts: 1,
      lastError: "boom",
    });
    expect(rewritten.seq).toBe(first.seq);
    expect(rewritten.state).toBe("failed");
    const listed = await store.listOutboxRecords();
    expect(listed.map((record) => [record.id, record.seq])).toEqual([
      ["outbox-a", first.seq],
      ["outbox-b", second.seq],
    ]);
  });

  it("upserts read-model tasks and events by id with seq preserved", async () => {
    const store = createIndexedDbOfflineStore({ idbFactory: new IDBFactory() });
    const stored = await store.putTask(task("task-1"));
    const updated = await store.putTask(task("task-1", { status: "assigned" }));
    expect(updated.seq).toBe(stored.seq);
    expect((await store.listTasks()).map((r) => r.task.status)).toEqual([
      "assigned",
    ]);
    await store.putTaskEvent(event("event-1", "task-1"));
    await store.putTaskEvent(event("event-2", "task-1"));
    expect(
      (await store.listTaskEvents()).map((r) => r.event.id),
    ).toEqual(["event-1", "event-2"]);
  });

  it("durability: a second store over the same factory sees every write (a real reload)", async () => {
    const factory = new IDBFactory();
    const firstBoot = createIndexedDbOfflineStore({ idbFactory: factory });
    const storedTask = await firstBoot.putTask(task("task-1"));
    await firstBoot.putTaskEvent(event("event-1", "task-1"));
    await firstBoot.putOutboxRecord(outboxRecord("outbox-a"));
    const blobRef = await firstBoot.putBlob(
      "photo-1",
      new Uint8Array([7, 8, 9]),
      { filename: "hedge.jpg", mime: "image/jpeg" },
    );
    // "Reload": a fresh store instance over the SAME factory/database.
    const reloaded = createIndexedDbOfflineStore({ idbFactory: factory });
    const tasks = await reloaded.listTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].seq).toBe(storedTask.seq);
    expect(tasks[0].task.status).toBe("new");
    expect((await reloaded.listTaskEvents()).map((r) => r.event.id)).toEqual([
      "event-1",
    ]);
    const records = await reloaded.listOutboxRecords();
    expect(records.map((record) => record.id)).toEqual(["outbox-a"]);
    await expect(reloaded.getBlobMeta("photo-1")).resolves.toMatchObject({
      ref: "photo-1",
      filename: "hedge.jpg",
      mime: "image/jpeg",
      size: 3,
    });
    expect(blobRef.size).toBe(3);
  });

  it("putBlob round-trips bytes and metadata; missing refs read null", async () => {
    const store = createIndexedDbOfflineStore({ idbFactory: new IDBFactory() });
    const blobRef = await store.putBlob("photo-1", new Uint8Array([1, 2]), {
      filename: "done.png",
      mime: "image/png",
    });
    expect(blobRef).toEqual({
      ref: "photo-1",
      filename: "done.png",
      mime: "image/png",
      size: 2,
    });
    const blob = await store.getBlob("photo-1");
    expect(blob?.bytes.length).toBe(2);
    expect(blob?.mime).toBe("image/png");
    await expect(store.getBlobMeta("missing")).resolves.toBeNull();
    await expect(store.getBlob("missing")).resolves.toBeNull();
    await expect(store.getOutboxRecord("missing")).resolves.toBeNull();
  });

  it("hands out fresh copies — mutating a read result never corrupts the store", async () => {
    const factory = new IDBFactory();
    const store = createIndexedDbOfflineStore({ idbFactory: factory });
    const stored = await store.putOutboxRecord(outboxRecord("outbox-a"));
    stored.state = "synced";
    stored.attempts = 99;
    const reread = await store.getOutboxRecord("outbox-a");
    expect(reread?.state).toBe("pending");
    expect(reread?.attempts).toBe(0);
    const listed = await store.listOutboxRecords();
    listed[0].state = "failed";
    expect((await store.getOutboxRecord("outbox-a"))?.state).toBe("pending");
  });

  it("rejects loudly when no IDB factory exists (never silently loses durability)", async () => {
    const store = createIndexedDbOfflineStore();
    await expect(store.putTask(task("task-1"))).rejects.toThrow(
      /IndexedDB is not available/,
    );
  });

  it("the outbox queue drives the IndexedDB store (pending → failed → synced)", async () => {
    const queue = createOutboxQueue(
      createIndexedDbOfflineStore({ idbFactory: new IDBFactory() }),
      { now: () => "2026-12-02T09:00:00.000Z" },
    );
    const enqueued = await queue.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: event("event-2", "task-1"),
        taskAfter: task("task-1", { status: "assigned" }),
      },
    });
    expect(enqueued.state).toBe("pending");
    expect(enqueued.attempts).toBe(0);
    const failed = await queue.markFailed(enqueued.id, "network down");
    expect(failed).toMatchObject({
      state: "failed",
      attempts: 1,
      lastError: "network down",
    });
    const synced = await queue.markSynced(enqueued.id);
    expect(synced).toMatchObject({ state: "synced" });
    const listed = await queue.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].state).toBe("synced");
  });
});

describe("default offline store selection (F-033)", () => {
  /**
   * BLOCKER (gv-tester, 2026-12-02): in a browser `indexedDB` is defined, so
   * `createDefaultOfflineStore()` selects the IndexedDB implementation — but
   * `createIndexedDbOfflineStore()` takes its factory ONLY from
   * `options.idbFactory` and never falls back to the global `indexedDB`.
   * The factory is therefore `undefined` and EVERY store operation rejects
   * ("IndexedDB is not available in this environment"). The supabase adapter
   * uses `createDefaultOfflineStore()` as its default, so in any browser
   * running the supabase path the first task method call throws. Node never
   * caught it: node has no global `indexedDB`, so the selection falls to the
   * in-memory implementation, and the supabase suites inject their stores.
   * Encoded as an EXPECTED failure (vitest `test.failing`) so the suite
   * stays green while the bug is open AND self-reverts to red the moment
   * the fix lands — the fixer must then flip this to a normal `it`.
   */
  it.fails(
    "uses IndexedDB when the global exists — two default stores share the database (reload semantics)",
    async () => {
      const globalWithIdb = globalThis as unknown as {
        indexedDB?: IDBFactory;
      };
      const original = globalWithIdb.indexedDB;
      globalWithIdb.indexedDB = new IDBFactory();
      try {
        const firstBoot = createDefaultOfflineStore();
        await firstBoot.putTask(task("task-1"));
        const reloaded = createDefaultOfflineStore();
        const tasks = await reloaded.listTasks();
        expect(tasks.map((r) => r.task.id)).toEqual(["task-1"]);
      } finally {
        if (original === undefined) {
          delete globalWithIdb.indexedDB;
        } else {
          globalWithIdb.indexedDB = original;
        }
      }
    },
  );
});

describe("default connectivity window wiring (F-033 deliverable 4)", () => {
  it("flips state on window online/offline events and honors navigator.onLine", () => {
    const handlers = new Map<string, (event: unknown) => void>();
    const fakeWindow = {
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        handlers.set(type, listener);
      },
    };
    const globalAny = globalThis as unknown as Record<string, unknown>;
    const originalWindow = globalAny.window;
    const originalNavigator = globalAny.navigator;
    globalAny.window = fakeWindow;
    // node >=21: globalThis.navigator is getter-only; swap it when possible
    // (the seed assertion is skipped otherwise).
    let navigatorOverridden = false;
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { onLine: false },
        configurable: true,
        writable: true,
      });
      navigatorOverridden = true;
    } catch {
      /* keep node's navigator — skip the seeded-state assertion below */
    }
    try {
      const connectivity = createDefaultConnectivity();
      if (navigatorOverridden) {
        expect(connectivity.online).toBe(false); // seeded from navigator.onLine
      }
      const seen: boolean[] = [];
      const unsubscribe = connectivity.onChange((online) => seen.push(online));
      handlers.get("online")?.(undefined);
      expect(connectivity.online).toBe(true);
      handlers.get("offline")?.(undefined);
      expect(connectivity.online).toBe(false);
      expect(seen).toEqual([true, false]);
      unsubscribe();
      handlers.get("online")?.(undefined);
      expect(seen).toEqual([true, false]); // unsubscribed — no more events
    } finally {
      globalAny.window = originalWindow;
      if (navigatorOverridden) {
        if (originalNavigator === undefined) {
          delete (globalThis as unknown as Record<string, unknown>).navigator;
        } else {
          Object.defineProperty(globalThis, "navigator", {
            value: originalNavigator,
            configurable: true,
            writable: true,
          });
        }
      }
    }
  });
});
