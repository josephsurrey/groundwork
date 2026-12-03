import { describe, expect, it, vi } from "vitest";
import type {
  GroundworkManualConnectivity,
  GroundworkNewTask,
  GroundworkOutboxRecord,
  GroundworkTask,
  OfflineStore,
} from "./types";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
} from "./offline";
import { createSimulatedSyncBackend } from "./sim-backend";
import { STUB_FIXTURE_PASSWORD, createStubData } from "./stub";
import type {
  SupabaseDataClient,
  SupabaseAuthSession,
  SupabaseTaskEventRow,
  SupabaseTaskEventsInsert,
  SupabaseTaskEventsSelectQuery,
  SupabaseTaskRow,
  SupabaseTasksInsert,
  SupabaseTasksSelectQuery,
  SupabaseTasksUpdate,
  SupabaseTasksUpdateQuery,
} from "./supabase";
import { createSupabaseData } from "./supabase";

/**
 * F-035 adapter suites: the full offline→sync loop (§7.9) proven on BOTH
 * adapters — an offline capture (with photo) syncs completely after a
 * simulated reconnect (AC1); a double flush is a no-op (AC2); a simulated
 * refusal is recorded and visible, never deleted (AC3). Blobs are asserted
 * by size/mime metadata only (text-only working agreement — never pixels).
 */

const TASK_INPUT: GroundworkNewTask = {
  description: "Trim the hedge by villa 4",
  photos: [
    { bytes: new Uint8Array([1, 2, 3, 4]), filename: "hedge.jpg", mime: "image/jpeg" },
  ],
};
const DONE_PHOTO: GroundworkNewTask = {
  description: "",
  photos: [
    { bytes: new Uint8Array([5, 6]), filename: "done.jpg", mime: "image/png" },
  ],
};

describe("stub adapter flush (F-035)", () => {
  async function offlineStub(options: {
    offlineStore?: OfflineStore;
    connectivity?: GroundworkManualConnectivity;
    syncBackend?: ReturnType<typeof createSimulatedSyncBackend>;
  } = {}) {
    const layer = createStubData({
      offlineStore: options.offlineStore,
      connectivity: options.connectivity,
      syncBackend: options.syncBackend,
    });
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("stub sign-in refused a fixture user");
    return layer;
  }

  it("an offline-captured task (with photo) fully syncs after reconnect (AC1)", async () => {
    const store = createInMemoryOfflineStore();
    const sim = createSimulatedSyncBackend();
    const connectivity = createManualConnectivity(false);
    const layer = await offlineStub({
      offlineStore: store,
      connectivity,
      syncBackend: sim,
    });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    const completed = await layer.tasks.completeTask(created.task.id, {
      note: "Hedge trimmed",
      photos: DONE_PHOTO.photos,
    });
    if (!completed.ok) throw new Error("completeTask refused an owned task");
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);

    // The reconnect (auto trigger) fires the flush — no manual hook needed;
    // a manual call in the same tick would report already-running.
    connectivity.setOnline(true);
    await vi.waitFor(async () => {
      const records = await layer.offline.listRecords();
      expect(records.map((r) => r.state)).toEqual(["synced", "synced", "synced"]);
    });
    // The simulated backend holds the task, its events in capture order,
    // and the photos under the deterministic paths (metadata only).
    const server = sim.snapshot();
    expect(server.tasks.map((t) => [t.id, t.status, t.photoRefs])).toEqual([
      [created.task.id, "done", [`default/${created.task.id}/1-hedge.jpg`]],
    ]);
    expect(server.events.map((e) => e.type)).toEqual([
      "created",
      "claimed",
      "completed",
    ]);
    expect(server.photos).toEqual([
      { path: `default/${created.task.id}/1-hedge.jpg`, filename: "hedge.jpg", mime: "image/jpeg", size: 4 },
      { path: `default/${created.task.id}/done/1-done.jpg`, filename: "done.jpg", mime: "image/png", size: 2 },
    ]);
    // Local and server read models agree after the flush.
    const local = await store.listTasks();
    expect(local.map((r) => [r.task.id, r.task.status])).toEqual(
      server.tasks.map((t) => [t.id, t.status]),
    );
    expect((await store.listTaskEvents()).map((r) => r.event.id)).toEqual(
      server.events.map((e) => e.id),
    );
  });

  it("flushing twice with no new writes is a no-op (AC2)", async () => {
    const sim = createSimulatedSyncBackend();
    const connectivity = createManualConnectivity(false);
    const layer = await offlineStub({ connectivity, syncBackend: sim });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    // First pass: the reconnect's auto trigger drains the queue.
    connectivity.setOnline(true);
    await vi.waitFor(async () => {
      const records = await layer.offline.listRecords();
      expect(records.map((r) => r.state)).toEqual(["synced"]);
    });

    // Second pass (manual hook): nothing eligible — nothing replays again.
    const second = await layer.offline.flush();

    expect(second).toEqual({ ran: true, synced: 0, refused: 0, failed: 0, deferred: 0 });
    expect(sim.snapshot().events).toHaveLength(1);
    expect(sim.snapshot().photos).toHaveLength(1);
  });

  it("a simulated refusal is recorded and visible, not deleted (AC3)", async () => {
    const store = createInMemoryOfflineStore();
    const sim = createSimulatedSyncBackend();
    const connectivity = createManualConnectivity(false);
    const layer = await offlineStub({
      offlineStore: store,
      connectivity,
      syncBackend: sim,
    });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    // First flush (the reconnect's auto trigger): the capture and the claim
    // apply server-side.
    connectivity.setOnline(true);
    await vi.waitFor(async () => {
      const records = await layer.offline.listRecords();
      expect(records.map((r) => r.state)).toEqual(["synced", "synced"]);
    });
    // The user completes offline (queued locally as before)…
    const completed = await layer.tasks.completeTask(created.task.id, {
      note: "Hedge trimmed",
    });
    if (!completed.ok) throw new Error("completeTask refused an owned task");
    // …and another device completes the same task server-side first.
    const otherDevice = recordFrom({
      kind: "lifecycle-event",
      payload: {
        event: {
          id: "event-other-device",
          taskId: created.task.id,
          type: "completed",
          actorId: "pm@groundwork.test",
          at: "2026-01-01T01:00:00.000Z",
          payload: { photoRefs: [] },
        },
        taskAfter: buildTask({
          id: created.task.id,
          status: "done",
          ownerId: "pm@groundwork.test",
        }),
      },
    });
    await sim.replay(otherDevice, { getBlob: async () => null });

    const result = await layer.offline.flush();

    expect(result).toEqual({ ran: true, synced: 0, refused: 1, failed: 0, deferred: 0 });
    // The refusal is recorded on the resolved record — never deleted.
    const records = await layer.offline.listRecords();
    const refusedRecord = records.find((r) => r.state === "refused");
    expect(refusedRecord).toBeDefined();
    expect(refusedRecord).toMatchObject({
      lastError: "This task is already done",
      attempts: 1,
    });
    // Correct-forward: the refused event is recorded server-side NOWHERE —
    // the simulated server keeps exactly the applied history.
    const refusedEventId =
      refusedRecord !== undefined && "event" in refusedRecord.payload
        ? refusedRecord.payload.event.id
        : null;
    expect(sim.snapshot().events.map((e) => e.id)).not.toContain(refusedEventId);
    // Conservative default: the local history keeps the attempt — the
    // divergence (both completions) shows in task detail.
    const history = await layer.tasks.listTaskEvents(created.task.id);
    if (!history.ok) throw new Error("listTaskEvents refused a valid task");
    expect(history.events.map((e) => e.type)).toEqual([
      "created",
      "claimed",
      "completed",
    ]);
    expect(history.events.some((e) => e.actorId === "gardener@groundwork.test")).toBe(true);
    // And the local task stays done — a refusal never rolls back history.
    const local = await store.listTasks();
    expect(local[0].task.status).toBe("done");
  });

  it("a reconnect fires the flush without the manual hook (auto trigger, adapter-level)", async () => {
    const sim = createSimulatedSyncBackend();
    const connectivity = createManualConnectivity(false);
    const layer = await offlineStub({ connectivity, syncBackend: sim });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");

    connectivity.setOnline(true);

    await vi.waitFor(async () => {
      const records = await layer.offline.listRecords();
      expect(records.map((r) => r.state)).toEqual(["synced"]);
    });
    expect(sim.snapshot().tasks).toHaveLength(1);
  });
});

function buildTask(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-0001",
    villageKey: "default",
    description: "Trim the hedge by villa 4",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function recordFrom(
  overrides: Partial<GroundworkOutboxRecord> &
    Pick<GroundworkOutboxRecord, "kind" | "payload">,
): GroundworkOutboxRecord {
  return {
    id: "outbox-replay-1",
    state: "pending",
    attempts: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    seq: 1,
    ...overrides,
  };
}

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

function sbSession(): SupabaseAuthSession {
  return {
    user: {
      email: "pm@groundwork.test",
      user_metadata: { display_name: "Pat Manager", role: "property-manager" },
    },
  };
}

describe("supabase adapter flush (F-035, stateful mock server)", () => {
  /**
   * A stateful mock server: inserts/updates/uploads are stored and served
   * back through the selects (the flush's dedupe + read-back), with the
   * migrations' unique-key semantics (PG 23505) on duplicate client-minted
   * ids. No network — the flush's real Supabase write paths are exercised
   * against this.
   */
  function statefulMock(session: SupabaseAuthSession | null = sbSession()) {
    const taskRows = new Map<string, SupabaseTaskRow>();
    const eventRows = new Map<string, SupabaseTaskEventRow>();
    const uploaded: Array<{ path: string; size: number; mime: string }> = [];
    let failTaskInsert = false;
    let failTaskUpdate = false;
    /** Mutable so tests can drop/restore the session (signed-out flush). */
    let activeSession: SupabaseAuthSession | null = session;
    const asRecord = (row: unknown) => row as unknown as Record<string, unknown>;
    const matches = (row: unknown, filters: Array<[string, string]>) =>
      filters.every(([column, value]) => asRecord(row)[column] === value);

    function tasksSelect(): SupabaseTasksSelectQuery {
      const filters: Array<[string, string]> = [];
      const query: SupabaseTasksSelectQuery = {
        eq: (column, value) => {
          filters.push([column, value]);
          return query;
        },
        order: () => query,
        limit: () => query,
        then: (onFulfilled, onRejected) =>
          Promise.resolve({
            data: [...taskRows.values()].filter((row) => matches(row, filters)),
            error: null,
          }).then(onFulfilled, onRejected),
      };
      return query;
    }

    function eventsSelect(): SupabaseTaskEventsSelectQuery {
      const filters: Array<[string, string]> = [];
      const query: SupabaseTaskEventsSelectQuery = {
        eq: (column, value) => {
          filters.push([column, value]);
          return query;
        },
        order: () => query,
        then: (onFulfilled, onRejected) =>
          Promise.resolve({
            data: [...eventRows.values()].filter((row) => matches(row, filters)),
            error: null,
          }).then(onFulfilled, onRejected),
      };
      return query;
    }

    const updateQuery = (changes: SupabaseTasksUpdate): SupabaseTasksUpdateQuery => {
      const filters: Array<[string, string]> = [];
      const query: SupabaseTasksUpdateQuery = {
        eq: (column, value) => {
          filters.push([column, value]);
          return query;
        },
        then: (onFulfilled, onRejected) => {
          if (failTaskUpdate) {
            return Promise.resolve({
              error: { message: "row update boom" },
            }).then(onFulfilled, onRejected);
          }
          for (const [id, row] of taskRows) {
            if (matches(row, filters)) {
              taskRows.set(id, { ...row, ...changes } as SupabaseTaskRow);
            }
          }
          return Promise.resolve({ error: null }).then(onFulfilled, onRejected);
        },
      };
      return query;
    };

    const client: SupabaseDataClient = {
      auth: {
        signInWithPassword: vi.fn(() =>
          Promise.resolve({ data: { session: activeSession }, error: null }),
        ),
        signOut: vi.fn(() => Promise.resolve({ error: null })),
        getSession: vi.fn(() =>
          Promise.resolve({ data: { session: activeSession }, error: null }),
        ),
        onAuthStateChange: vi.fn(() => ({
          data: { subscription: { unsubscribe: vi.fn() } },
        })),
      },
      from: ((table: string) =>
        table === "task_events"
          ? {
              insert: vi.fn(async (row: SupabaseTaskEventsInsert) => {
                if (eventRows.has(row.id)) {
                  return {
                    error: {
                      message: "duplicate key value violates unique constraint",
                      code: "23505",
                    },
                  };
                }
                eventRows.set(row.id, row as unknown as SupabaseTaskEventRow);
                return { error: null };
              }),
              select: eventsSelect,
            }
          : {
              insert: vi.fn(async (row: SupabaseTasksInsert) => {
                if (failTaskInsert) {
                  return { error: { message: "boom" } };
                }
                if (taskRows.has(row.id)) {
                  return {
                    error: {
                      message: "duplicate key value violates unique constraint",
                      code: "23505",
                    },
                  };
                }
                taskRows.set(row.id, { ...row });
                return { error: null };
              }),
              select: tasksSelect,
              update: (changes: SupabaseTasksUpdate) => updateQuery(changes),
            }) as unknown as SupabaseDataClient["from"],
      storage: {
        from: () => ({
          upload: vi.fn(
            async (path: string, body: Uint8Array, opts?: { contentType?: string }) => {
              uploaded.push({ path, size: body.length, mime: opts?.contentType ?? "" });
              return { data: { path }, error: null };
            },
          ),
          createSignedUrl: vi.fn(async () => ({ data: null, error: null })),
        }),
      },
    };
    return {
      client,
      taskRows,
      eventRows,
      uploaded,
      createClient: vi.fn(() => client),
      setFailTaskInsert: (value: boolean) => {
        failTaskInsert = value;
      },
      setFailTaskUpdate: (value: boolean) => {
        failTaskUpdate = value;
      },
      setSession: (value: SupabaseAuthSession | null) => {
        activeSession = value;
      },
    };
  }

  function supabaseLayer(options: {
    mock: ReturnType<typeof statefulMock>;
    connectivity?: GroundworkManualConnectivity;
    offlineStore?: OfflineStore;
  }) {
    return createSupabaseData(CONFIG, {
      createClient: options.mock.createClient,
      connectivity: options.connectivity,
      offlineStore: options.offlineStore,
    });
  }

  it("an offline-captured task (with photo) fully syncs after reconnect (AC1)", async () => {
    const mock = statefulMock();
    const store = createInMemoryOfflineStore();
    const connectivity = createManualConnectivity(false);
    const layer = supabaseLayer({ mock, connectivity, offlineStore: store });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    const completed = await layer.tasks.completeTask(created.task.id, {
      note: "Hedge trimmed",
      photos: DONE_PHOTO.photos,
    });
    if (!completed.ok) throw new Error("completeTask refused an owned task");
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);

    // The reconnect (auto trigger) fires the flush — no manual hook needed.
    connectivity.setOnline(true);
    await vi.waitFor(async () => {
      const records = await layer.offline.listRecords();
      expect(records.map((r) => r.state)).toEqual(["synced", "synced", "synced"]);
    });
    // The server holds the task row, its events in capture order, and the
    // uploaded photos (asserted by path/size/mime metadata only).
    const taskRow = [...mock.taskRows.values()][0];
    expect(taskRow).toMatchObject({
      status: "done",
      owner_id: "pm@groundwork.test",
      photo_refs: [`default/${created.task.id}/1-hedge.jpg`],
    });
    expect([...mock.eventRows.values()].map((row) => row.type)).toEqual([
      "created",
      "claimed",
      "completed",
    ]);
    expect(mock.uploaded.map((photo) => [photo.path, photo.mime])).toEqual([
      [`default/${created.task.id}/1-hedge.jpg`, "image/jpeg"],
      [`default/${created.task.id}/done/1-done.jpg`, "image/png"],
    ]);
    const completedRow = [...mock.eventRows.values()].find(
      (row) => row.type === "completed",
    );
    const completedRefs =
      (completedRow?.payload as { photoRefs?: string[] } | null | undefined)
        ?.photoRefs ?? [];
    expect(completedRefs).toEqual([
      `default/${created.task.id}/done/1-done.jpg`,
    ]);
    // Local and server read models agree after the flush.
    const local = await store.listTasks();
    expect(
      local.map((r) => [r.task.id, r.task.status, r.task.photoRefs]),
    ).toEqual([[created.task.id, "done", [`default/${created.task.id}/1-hedge.jpg`]]]);
    expect((await store.listTaskEvents()).map((r) => r.event.id)).toEqual([
      ...mock.eventRows.keys(),
    ]);
  });

  it("a queued-failed record applies on flush and the read models agree (AC1, online-failure path)", async () => {
    const mock = statefulMock();
    const connectivity = createManualConnectivity(true);
    const layer = supabaseLayer({ mock, connectivity });
    mock.setFailTaskInsert(true);
    await expect(
      layer.tasks.createTask({ description: "Doomed" }),
    ).resolves.toMatchObject({ ok: false, reason: "unavailable" });
    // The caller was told unavailable: nothing applied locally (F-033).
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
    mock.setFailTaskInsert(false);

    // The manual retry hook (force) makes the failed record eligible past
    // its backoff immediately.
    const result = await layer.offline.flush({ force: true });

    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "synced",
    ]);
    // The flush applied the record: the offline read model now serves the
    // task and agrees with the server rows.
    connectivity.setOnline(false);
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [expect.objectContaining({ description: "Doomed", status: "new" })],
    });
  });

  it("a refusal is recorded on the record; the server keeps the applied history (AC3)", async () => {
    const mock = statefulMock();
    const store = createInMemoryOfflineStore();
    const layer = supabaseLayer({ mock, offlineStore: store });
    const created = await layer.tasks.createTask({ description: "Online" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    const completed = await layer.tasks.completeTask(created.task.id, {
      note: "Done",
    });
    if (!completed.ok) throw new Error("completeTask refused an owned task");
    // A double-complete after reconnect: a stale view queues a second
    // completed event and the flush replays it.
    const replayed = recordFrom({
      kind: "lifecycle-event",
      payload: {
        event: {
          id: "event-double-complete",
          taskId: created.task.id,
          type: "completed",
          actorId: "pm@groundwork.test",
          at: "2026-01-01T02:00:00.000Z",
          payload: { photoRefs: [] },
        },
        taskAfter: { ...completed.task },
      },
    });
    await store.putOutboxRecord(replayed);

    const result = await layer.offline.flush();

    expect(result).toEqual({ ran: true, synced: 0, refused: 1, failed: 0, deferred: 0 });
    const records = await layer.offline.listRecords();
    expect(records.map((r) => r.state)).toEqual([
      "synced",
      "synced",
      "synced",
      "refused",
    ]);
    // Recorded, never deleted: the refused record keeps the message.
    expect(records[3]).toMatchObject({
      lastError: "This task is already done",
      attempts: 1,
    });
    // Correct-forward: the server kept exactly the applied history (the
    // refused event never landed); the local history is untouched.
    expect(mock.eventRows.size).toBe(3);
    expect((await store.getOutboxRecord(replayed.id))?.state).toBe("refused");
  });

  it("a lost row update is repaired by the next pass's dedupe branch (event landed, update lost)", async () => {
    const mock = statefulMock();
    const store = createInMemoryOfflineStore();
    const layer = supabaseLayer({ mock, offlineStore: store });
    const created = await layer.tasks.createTask({ description: "Sync task" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    // The claim's event lands but the tasks-row update fails (transient):
    // the record queues failed and nothing applied locally (F-033).
    mock.setFailTaskUpdate(true);
    await expect(layer.tasks.claimTask(created.task.id)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(mock.taskRows.get(created.task.id)).toMatchObject({ status: "new" });
    mock.setFailTaskUpdate(false);

    const result = await layer.offline.flush({ force: true });

    expect(result).toEqual({
      ran: true,
      synced: 1,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "synced",
      "synced",
    ]);
    // The repair: the row now carries the transition the first pass lost;
    // the event was deduped (never re-inserted).
    expect(mock.taskRows.get(created.task.id)).toMatchObject({
      status: "assigned",
      owner_id: "pm@groundwork.test",
    });
    expect([...mock.eventRows.values()].map((row) => row.type)).toEqual([
      "created",
      "claimed",
    ]);
    // Local and server read models agree on the repaired state.
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [
        expect.objectContaining({ id: created.task.id, status: "assigned" }),
      ],
    });
  });

  it("a signed-out flush fails transiently, retries, and syncs after sign-in", async () => {
    const mock = statefulMock();
    const store = createInMemoryOfflineStore();
    const connectivity = createManualConnectivity(false);
    const layer = supabaseLayer({ mock, connectivity, offlineStore: store });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "pending",
    ]);

    // The session is gone when connectivity returns: the flush fails
    // transiently (a signed-out record is retryable, not poisoned on sight).
    mock.setSession(null);
    connectivity.setOnline(true);
    await vi.waitFor(async () => {
      expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
        "failed",
      ]);
    });
    const failed = await layer.offline.listRecords();
    expect(failed[0]).toMatchObject({
      attempts: 1,
      lastError: "Sign in to sync queued tasks",
    });

    // Signed back in: the manual retry hook (force) syncs the record and
    // the read models agree.
    mock.setSession(sbSession());
    const result = await layer.offline.flush({ force: true });
    expect(result).toEqual({
      ran: true,
      synced: 1,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect(mock.taskRows.get(created.task.id)).toMatchObject({
      status: "new",
      photo_refs: [`default/${created.task.id}/1-hedge.jpg`],
    });
    connectivity.setOnline(false);
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [expect.objectContaining({ id: created.task.id, status: "new" })],
    });
  });

  // gv-tester probe (re-test): the repair branch's no-rewind guard — a lost
  // transition whose row has since MOVED ON must be reported (already-
  // applied, server state), never repaired backward over a newer write.
  it("the dedupe-branch repair does not rewind a row that moved past the lost transition", async () => {
    const mock = statefulMock();
    const store = createInMemoryOfflineStore();
    const layer = supabaseLayer({ mock, offlineStore: store });
    const created = await layer.tasks.createTask({ description: "Race task" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    // Our claim's event lands but its row update is lost (record failed).
    mock.setFailTaskUpdate(true);
    await expect(layer.tasks.claimTask(created.task.id)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(mock.taskRows.get(created.task.id)).toMatchObject({ status: "new" });
    mock.setFailTaskUpdate(false);
    // Meanwhile the row moves on: PM assigns (from new) and completes —
    // newer writes the stale claim must not rewind.
    const assigned = await layer.tasks.assignTask(created.task.id, "pm@groundwork.test");
    if (!assigned.ok) throw new Error("assignTask refused a new task");
    const done = await layer.tasks.completeTask(created.task.id, { note: "Done" });
    if (!done.ok) throw new Error("completeTask refused an owned task");

    const result = await layer.offline.flush({ force: true });

    // The stale claim replays, dedupes on its event id, and the row has
    // moved past the claim's precondition (done): report only — the repair
    // guard must NOT re-issue the claim's row changes.
    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect(mock.taskRows.get(created.task.id)).toMatchObject({
      status: "done",
      owner_id: "pm@groundwork.test",
    });
    expect([...mock.eventRows.values()].map((row) => row.type)).toEqual([
      "created",
      "claimed",
      "assigned",
      "completed",
    ]);
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "synced",
      "synced",
      "synced",
      "synced",
    ]);
  });

  // gv-tester probe (re-test): the repair branch's row-gone guard — an event
  // whose task row vanished server-side (contradictory state, no app flow
  // deletes rows) still resolves the record (no crash, no retry loop).
  it("the dedupe-branch repair with a vanished task row resolves already-applied without a task", async () => {
    const mock = statefulMock();
    const store = createInMemoryOfflineStore();
    const layer = supabaseLayer({ mock, offlineStore: store });
    const created = await layer.tasks.createTask({ description: "Vanish task" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    mock.setFailTaskUpdate(true);
    await expect(layer.tasks.claimTask(created.task.id)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    mock.setFailTaskUpdate(false);
    // The task row disappears server-side (artificial: no app flow deletes
    // rows) while its claimed event remains.
    mock.taskRows.delete(created.task.id);

    const result = await layer.offline.flush({ force: true });

    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect((await layer.offline.listRecords()).map((r) => r.state)).toEqual([
      "synced",
      "synced",
    ]);
    // The event was never re-inserted (dedupe) and nothing threw.
    expect([...mock.eventRows.values()].map((row) => row.type)).toEqual([
      "created",
      "claimed",
    ]);
  });
});
