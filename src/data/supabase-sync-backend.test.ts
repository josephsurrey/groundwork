import { describe, expect, it, vi } from "vitest";
import type {
  GroundworkManualConnectivity,
  GroundworkOutboxRecord,
  GroundworkTask,
  GroundworkTaskEvent,
  OfflineStore,
} from "./types";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
} from "./offline";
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
} from "./supabase-client";
import { createSupabaseData } from "./supabase";
import { DEFAULT_VILLAGE_KEY } from "./types";
import { TASK_LIFECYCLE_MESSAGES } from "./task-validation";

/**
 * F-042 (deliverable 4): the Supabase adapter's sync backend — the real
 * write paths the flush replays through (supabase.ts's createSupabaseSync-
 * Backend). The consumer suites (offline-flush) pin the happy loop; this
 * suite pins the error-injection branches: signed-out replay, select
 * failures, missing blob bytes, upload/insert/update errors with the
 * migrations' PG codes (23505 dedupe-as-success, 42501 RLS refusal), the
 * dedupe repair branch, and the unhandled-record catch. The mock is the
 * same stateful-server shape offline-flush.test.ts uses, with per-test
 * error switches (tests set `mock.errors.*` before flushing).
 */

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

type PgError = { message: string; code?: string };

const GARDENER = "gardener@groundwork.test";

function sbSession(): SupabaseAuthSession {
  return {
    user: {
      email: "gardener@groundwork.test",
      user_metadata: { display_name: "Gwen Gardener", role: "gardening-team" },
    },
  };
}

function buildTask(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-0001",
    villageKey: DEFAULT_VILLAGE_KEY,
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
    id: "event-claim",
    taskId: "task-0001",
    type: "claimed",
    actorId: GARDENER,
    at: "2026-01-01T00:01:00.000Z",
    payload: { ownerId: GARDENER },
    ...overrides,
  };
}

function rowFrom(task: GroundworkTask): SupabaseTaskRow {
  return {
    id: task.id,
    village_key: task.villageKey,
    description: task.description,
    photo_refs: task.photoRefs,
    location_source: task.location.source,
    location_lat: task.location.lat ?? null,
    location_lon: task.location.lon ?? null,
    location_accuracy_m: task.location.accuracyM ?? null,
    location_note: task.location.note ?? null,
    status: task.status,
    team: task.team ?? null,
    specialty_tags: task.specialtyTags ?? [],
    owner_id: task.ownerId ?? null,
    zone_id: task.zoneId ?? null,
    schedule_id: task.scheduleId ?? null,
    generation_run_id: task.generationRunId ?? null,
    scheduled_for: task.scheduledFor ?? null,
    resident_unit: task.resident?.unit ?? null,
    resident_lumin_ref: task.resident?.luminRef ?? null,
    resident_requester_name: task.resident?.requesterName ?? null,
    created_by: task.createdBy,
    created_at: task.createdAt,
  };
}

function eventRowFrom(event: GroundworkTaskEvent): SupabaseTaskEventRow {
  return {
    id: event.id,
    task_id: event.taskId,
    village_key: DEFAULT_VILLAGE_KEY,
    type: event.type,
    actor_id: event.actorId,
    at: event.at,
    // The real table stores the jsonb payload; the row type carries the
    // open Record shape (the insert type keeps the payload interface).
    payload: event.payload as unknown as Record<string, unknown>,
  };
}

function createRecord(
  task: GroundworkTask = buildTask(),
  event?: GroundworkTaskEvent,
  blobRefs?: GroundworkOutboxRecord["blobRefs"],
): GroundworkOutboxRecord {
  const createdEvent = event ?? {
    id: "event-created",
    taskId: task.id,
    type: "created" as const,
    actorId: task.createdBy,
    at: task.createdAt,
    payload: { description: task.description },
  };
  return {
    id: "outbox-create-1",
    kind: "create-task",
    payload: { task, createdEvent },
    ...(blobRefs === undefined ? {} : { blobRefs }),
    state: "pending",
    attempts: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    seq: 1,
  };
}

function lifecycleRecord(
  event: GroundworkTaskEvent = buildEvent(),
  taskAfter: GroundworkTask = buildTask({ status: "assigned", ownerId: GARDENER }),
  blobRefs?: GroundworkOutboxRecord["blobRefs"],
): GroundworkOutboxRecord {
  return {
    id: "outbox-lifecycle-1",
    kind: "lifecycle-event",
    payload: { event, taskAfter },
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

function syncMock(initial: {
  session?: SupabaseAuthSession | null;
  taskRows?: SupabaseTaskRow[];
  eventRows?: SupabaseTaskEventRow[];
} = {}) {
  const taskRows = new Map<string, SupabaseTaskRow>();
  const eventRows = new Map<string, SupabaseTaskEventRow>();
  const uploads: Array<{ path: string; size: number; mime: string }> = [];
  let session = initial.session === undefined ? sbSession() : initial.session;
  for (const row of initial.taskRows ?? []) taskRows.set(row.id, row);
  for (const row of initial.eventRows ?? []) eventRows.set(row.id, row);
  /** Per-test error switches (set before the flush). */
  const errors: {
    taskSelect: PgError | null;
    eventSelect: PgError | null;
    taskInsert: PgError | null;
    eventInsert: PgError | null;
    taskUpdate: PgError | null;
    upload: PgError | null;
  } = {
    taskSelect: null,
    eventSelect: null,
    taskInsert: null,
    eventInsert: null,
    taskUpdate: null,
    upload: null,
  };
  /** Reject instead of resolving (transport failure → the catch branch). */
  let rejectGetSession: unknown = null;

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
          data: errors.taskSelect === null
            ? [...taskRows.values()].filter((row) => matches(row, filters))
            : null,
          error: errors.taskSelect,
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
          data: errors.eventSelect === null
            ? [...eventRows.values()].filter((row) => matches(row, filters))
            : null,
          error: errors.eventSelect,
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
        if (errors.taskUpdate !== null) {
          return Promise.resolve({ error: errors.taskUpdate }).then(
            onFulfilled,
            onRejected,
          );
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
        Promise.resolve({ data: { session }, error: null }),
      ),
      signOut: vi.fn(() => Promise.resolve({ error: null })),
      getSession: vi.fn(() => {
        if (rejectGetSession !== null) return Promise.reject(rejectGetSession);
        return Promise.resolve({ data: { session }, error: null });
      }),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: ((table: string) =>
      table === "task_events"
        ? {
            insert: vi.fn(async (row: SupabaseTaskEventsInsert) => {
              if (errors.eventInsert !== null) return { error: errors.eventInsert };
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
              if (errors.taskInsert !== null) return { error: errors.taskInsert };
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
            if (errors.upload !== null) {
              return { data: null, error: errors.upload };
            }
            uploads.push({
              path,
              size: body.length,
              mime: opts?.contentType ?? "",
            });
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
    uploads,
    createClient: vi.fn(() => client),
    errors,
    setSession: (value: SupabaseAuthSession | null) => {
      session = value;
    },
    setRejectGetSession: (value: unknown) => {
      rejectGetSession = value;
    },
  };
}

/** Harness: an online layer (no auto flush — the state never transitions)
 * over an in-memory store; records are enqueued raw and flushed once. */
async function layerWithFlush(
  mock: ReturnType<typeof syncMock>,
  record: GroundworkOutboxRecord,
  blobs: Array<{ ref: string; bytes: Uint8Array; filename: string; mime: string; size: number }> = [],
) {
  const store: OfflineStore = createInMemoryOfflineStore();
  for (const blob of blobs) {
    await store.putBlob(blob.ref, blob.bytes, {
      filename: blob.filename,
      mime: blob.mime,
    });
  }
  const connectivity: GroundworkManualConnectivity = createManualConnectivity(true);
  const layer = createSupabaseData(CONFIG, {
    createClient: mock.createClient,
    connectivity,
    offlineStore: store,
  });
  const outbox = createOutboxQueue(store);
  await outbox.enqueue({ kind: record.kind, payload: record.payload, ...(record.blobRefs === undefined ? {} : { blobRefs: record.blobRefs }) });
  const result = await layer.offline.flush();
  const records = await layer.offline.listRecords();
  return { result, records, store };
}

describe("supabase sync backend: create-task replay (F-042)", () => {
  it("replays a capture through the real write paths and applies it locally", async () => {
    const mock = syncMock();
    const { result, records, store } = await layerWithFlush(mock, createRecord());

    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect(records.map((r) => r.state)).toEqual(["synced"]);
    expect([...mock.taskRows.keys()]).toEqual(["task-0001"]);
    expect([...mock.eventRows.values()].map((r) => r.type)).toEqual(["created"]);
    // The replay's applied result converged the local read model.
    expect((await store.listTasks()).map((r) => r.task.id)).toEqual(["task-0001"]);
    expect((await store.listTaskEvents()).map((r) => r.event.id)).toEqual([
      "event-created",
    ]);
  });

  it("uploads queued photos before inserting the row and stores the substituted refs", async () => {
    const mock = syncMock();
    const { result, store } = await layerWithFlush(
      mock,
      createRecord(undefined, undefined, [HEDGE_REF]),
      [{ ...HEDGE_REF, bytes: new Uint8Array([1, 2, 3, 4]) }],
    );

    expect(result.synced).toBe(1);
    expect(mock.uploads.map((u) => [u.path, u.size, u.mime])).toEqual([
      [`default/task-0001/1-hedge.jpg`, 4, "image/jpeg"],
    ]);
    expect(mock.taskRows.get("task-0001")?.photo_refs).toEqual([
      `default/task-0001/1-hedge.jpg`,
    ]);
    expect((await store.listTasks())[0].task.photoRefs).toEqual([
      `default/task-0001/1-hedge.jpg`,
    ]);
  });

  it("fails the replay when signed out (the queue waits for a session)", async () => {
    const mock = syncMock({ session: null });
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result).toEqual({ ran: true, synced: 0, refused: 0, failed: 1, deferred: 0 });
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Sign in to sync queued tasks",
    });
    expect(mock.taskRows.size).toBe(0);
  });

  it("maps a tasks-table select error to a transient failure", async () => {
    const mock = syncMock();
    mock.errors.taskSelect = { message: "select boom" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not read the task: select boom",
    });
  });

  it("maps a task_events select error to a transient failure", async () => {
    const mock = syncMock();
    mock.errors.eventSelect = { message: "events boom" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not read the task event: events boom",
    });
  });

  it("fails the replay when the queued photo bytes are missing", async () => {
    const mock = syncMock();
    const { result, records } = await layerWithFlush(
      mock,
      createRecord(undefined, undefined, [HEDGE_REF]),
    );

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Queued photo bytes are missing",
    });
    expect(mock.taskRows.size).toBe(0);
  });

  it("maps a storage upload error to a transient failure", async () => {
    const mock = syncMock();
    mock.errors.upload = { message: "upload boom" };
    const { result, records } = await layerWithFlush(
      mock,
      createRecord(undefined, undefined, [HEDGE_REF]),
      [{ ...HEDGE_REF, bytes: new Uint8Array([1, 2, 3, 4]) }],
    );

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not save the photo: upload boom",
    });
  });

  it("maps an RLS refusal (42501) on the task insert to a recorded refusal", async () => {
    const mock = syncMock();
    mock.errors.taskInsert = { message: "row-level security", code: "42501" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result).toEqual({ ran: true, synced: 0, refused: 1, failed: 0, deferred: 0 });
    expect(records[0]).toMatchObject({
      state: "refused",
      lastError: "The server refused the task: row-level security",
    });
  });

  it("maps an unknown insert error to a transient failure", async () => {
    const mock = syncMock();
    mock.errors.taskInsert = { message: "insert boom", code: "XX000" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not save the task: insert boom",
    });
  });

  it("treats a lost insert race (23505, row now present) as already-applied", async () => {
    const raced = buildTask({ status: "assigned", ownerId: GARDENER });
    const mock = syncMock({ taskRows: [rowFrom(raced)] });
    // No 23505 code injection needed: the mock's own unique-key semantics
    // fire because the row already exists.
    const { result, records, store } = await layerWithFlush(mock, createRecord());

    expect(result.synced).toBe(1);
    expect(records.map((r) => r.state)).toEqual(["synced"]);
    // The server's row was never rewritten by the losing insert.
    expect(mock.taskRows.get("task-0001")?.status).toBe("assigned");
    // The dedupe result carried the server task to the local model.
    expect((await store.listTasks())[0].task.status).toBe("assigned");
  });

  it("fails when a 23505 insert race finds no row (the write never lands)", async () => {
    const mock = syncMock();
    mock.errors.taskInsert = { message: "duplicate", code: "23505" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not save the task: duplicate",
    });
  });

  it("treats a duplicate created event (23505) as applied — the event already landed", async () => {
    const mock = syncMock({ eventRows: [eventRowFrom(buildEvent({ id: "event-created", type: "created", actorId: GARDENER, payload: { description: "Trim the hedge by villa 4" } }))] });
    const { result } = await layerWithFlush(mock, createRecord());

    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
  });

  it("maps an RLS refusal (42501) on the event insert to a recorded refusal", async () => {
    const mock = syncMock();
    mock.errors.eventInsert = { message: "row-level security", code: "42501" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.refused).toBe(1);
    expect(records[0]).toMatchObject({
      state: "refused",
      lastError: "The server refused the task event: row-level security",
    });
  });

  it("maps an unknown event insert error to a transient failure", async () => {
    const mock = syncMock();
    mock.errors.eventInsert = { message: "events boom", code: "XX000" };
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not save the task event: events boom",
    });
  });
});

describe("supabase sync backend: lifecycle-event replay (F-042)", () => {
  it("fails the replay when signed out", async () => {
    const mock = syncMock({ session: null });
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Sign in to sync queued tasks",
    });
  });

  it("repairs a landed event's missing row update while the server still allows the transition", async () => {
    // A prior pass landed the event but lost the tasks-row update: the
    // dedupe branch re-issues the row changes (the repair, §7.17).
    const mock = syncMock({
      taskRows: [rowFrom(buildTask())],
      eventRows: [eventRowFrom(buildEvent())],
    });
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.synced).toBe(1);
    expect(records.map((r) => r.state)).toEqual(["synced"]);
    expect(mock.taskRows.get("task-0001")).toMatchObject({
      status: "assigned",
      owner_id: GARDENER,
    });
  });

  it("fails when the dedupe repair's row update is still failing", async () => {
    const mock = syncMock({
      taskRows: [rowFrom(buildTask())],
      eventRows: [eventRowFrom(buildEvent())],
    });
    mock.errors.taskUpdate = { message: "row boom" };
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not update the task: row boom",
    });
  });

  it("reports the server's state when the row has moved past the event's precondition", async () => {
    // Another device completed the task: re-applying the claim would rewind
    // it — the branch refuses the repair and reports the server's state.
    const mock = syncMock({
      taskRows: [rowFrom(buildTask({ status: "done" }))],
      eventRows: [eventRowFrom(buildEvent())],
    });
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.synced).toBe(1);
    expect(records.map((r) => r.state)).toEqual(["synced"]);
    // The server's row was never touched by the stale replay.
    expect(mock.taskRows.get("task-0001")?.status).toBe("done");
  });

  it("reports already-applied with the event alone when the task row is gone", async () => {
    const mock = syncMock({ eventRows: [eventRowFrom(buildEvent())] });
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.synced).toBe(1);
    expect(records.map((r) => r.state)).toEqual(["synced"]);
  });

  it("refuses an event for a task the server never saw", async () => {
    const mock = syncMock();
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.refused).toBe(1);
    expect(records[0]).toMatchObject({
      state: "refused",
      lastError: TASK_LIFECYCLE_MESSAGES.taskNotFound,
    });
  });

  it("refuses a transition the server's state forbids (complete on a new task)", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask())] });
    const { result, records } = await layerWithFlush(
      mock,
      lifecycleRecord(
        buildEvent({ id: "event-complete", type: "completed", payload: {} }),
        buildTask({ status: "done" }),
      ),
    );

    expect(result.refused).toBe(1);
    expect(records[0]).toMatchObject({
      state: "refused",
      lastError: "Claim or assign the task before completing it",
    });
  });

  it("replays a zoned event: the row's zone_id updates (F-048, gv-tester)", async () => {
    // An offline PM zone correction queued as a zoned lifecycle event: the
    // flush replays it through rowChangesForEvent → the row's zone_id.
    const mock = syncMock({ taskRows: [rowFrom(buildTask({ zoneId: "zone-old" }))] });
    const { result, records, store } = await layerWithFlush(
      mock,
      lifecycleRecord(
        buildEvent({ id: "event-zone", type: "zoned", payload: { zoneId: "zone-new" } }),
        buildTask({ status: "new", zoneId: "zone-new" }),
      ),
    );

    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect(records.map((r) => r.state)).toEqual(["synced"]);
    expect(mock.taskRows.get("task-0001")?.zone_id).toBe("zone-new");
    // The applied result converged the local read model too.
    expect((await store.listTasks())[0].task.zoneId).toBe("zone-new");
  });

  it("replays a zoned clear: the row's zone_id is nulled (F-048, gv-tester)", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask({ zoneId: "zone-old" }))] });
    const { result, store } = await layerWithFlush(
      mock,
      lifecycleRecord(
        buildEvent({ id: "event-zone-clear", type: "zoned", payload: { zoneId: null } }),
        buildTask({ status: "new", zoneId: undefined }),
      ),
    );

    expect(result.synced).toBe(1);
    expect(mock.taskRows.get("task-0001")?.zone_id).toBeNull();
    expect((await store.listTasks())[0].task.zoneId).toBeUndefined();
  });

  it("fails a completion whose queued photo bytes are missing (the event never points at a missing object)", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask({ status: "assigned", ownerId: GARDENER }))] });
    const { result, records } = await layerWithFlush(
      mock,
      lifecycleRecord(
        buildEvent({ id: "event-complete", type: "completed", payload: {} }),
        buildTask({ status: "done" }),
        [HEDGE_REF],
      ),
    );

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Queued photo bytes are missing",
    });
    expect([...mock.eventRows.values()]).toHaveLength(0);
  });

  it("maps a completion-photo upload error to a transient failure", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask({ status: "assigned", ownerId: GARDENER }))] });
    mock.errors.upload = { message: "upload boom" };
    const { result, records } = await layerWithFlush(
      mock,
      lifecycleRecord(
        buildEvent({ id: "event-complete", type: "completed", payload: {} }),
        buildTask({ status: "done" }),
        [HEDGE_REF],
      ),
      [{ ...HEDGE_REF, bytes: new Uint8Array([1, 2, 3, 4]) }],
    );

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not save the photo: upload boom",
    });
  });

  it("replays a completion: photos under done/, refs substituted, the row updated", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask({ status: "assigned", ownerId: GARDENER }))] });
    const { result, records, store } = await layerWithFlush(
      mock,
      lifecycleRecord(
        buildEvent({ id: "event-complete", type: "completed", payload: { note: "Hedge trimmed" } }),
        buildTask({ status: "done" }),
        [HEDGE_REF],
      ),
      [{ ...HEDGE_REF, bytes: new Uint8Array([1, 2, 3, 4]) }],
    );

    expect(result).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect(records.map((r) => r.state)).toEqual(["synced"]);
    expect(mock.uploads.map((u) => u.path)).toEqual([
      `default/task-0001/done/1-hedge.jpg`,
    ]);
    expect(mock.taskRows.get("task-0001")).toMatchObject({ status: "done" });
    const storedEvent = [...mock.eventRows.values()].find((r) => r.type === "completed");
    expect((storedEvent?.payload as { photoRefs?: string[] }).photoRefs).toEqual([
      `default/task-0001/done/1-hedge.jpg`,
    ]);
    // The applied result converged the local read model (status + history).
    expect((await store.listTasks())[0].task.status).toBe("done");
    expect((await store.listTaskEvents()).map((r) => r.event.type)).toContain(
      "completed",
    );
  });

  it("treats a duplicate event insert (23505) as already-applied (dedupe is success, the row's state is reported)", async () => {
    // The row is still "new" (the transition is legal) but the event id
    // already exists server-side — the raced read reports the row.
    const mock = syncMock({ taskRows: [rowFrom(buildTask())] });
    mock.errors.eventInsert = { message: "duplicate", code: "23505" };
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.synced).toBe(1);
    expect(records.map((r) => r.state)).toEqual(["synced"]);
  });

  it("maps an RLS refusal (42501) on the event insert to a recorded refusal", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask())] });
    mock.errors.eventInsert = { message: "row-level security", code: "42501" };
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.refused).toBe(1);
    expect(records[0]).toMatchObject({
      state: "refused",
      lastError: "The server refused the task event: row-level security",
    });
  });

  it("maps an unknown event insert error to a transient failure", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask())] });
    mock.errors.eventInsert = { message: "events boom", code: "XX000" };
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not save the task event: events boom",
    });
  });

  it("fails when the event landed but the tasks-row update did not (the next pass repairs)", async () => {
    const mock = syncMock({ taskRows: [rowFrom(buildTask())] });
    mock.errors.taskUpdate = { message: "row boom" };
    const { result, records } = await layerWithFlush(mock, lifecycleRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "Could not update the task: row boom",
    });
    // The event landed server-side even though the record is failed (§7.5).
    expect([...mock.eventRows.values()].map((r) => r.type)).toEqual(["claimed"]);
  });

  it("refuses photo-attach records (no F-033 flow enqueues them)", async () => {
    const mock = syncMock();
    const record = {
      ...lifecycleRecord(),
      kind: "photo-attach",
      payload: { taskId: "task-0001", index: 0 },
    } as unknown as GroundworkOutboxRecord;
    const { result, records } = await layerWithFlush(mock, record);

    expect(result.refused).toBe(1);
    expect(records[0]).toMatchObject({
      state: "refused",
      lastError: "photo-attach records have no replay flow",
    });
  });
});

describe("supabase sync backend: transport failures (F-042)", () => {
  it("maps a thrown Error from the client to a transient failure carrying its message", async () => {
    const mock = syncMock();
    mock.setRejectGetSession(new Error("network down"));
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({ state: "failed", lastError: "network down" });
  });

  it("maps a non-Error throw to the generic unavailable message", async () => {
    const mock = syncMock();
    mock.setRejectGetSession("boom");
    const { result, records } = await layerWithFlush(mock, createRecord());

    expect(result.failed).toBe(1);
    expect(records[0]).toMatchObject({
      state: "failed",
      lastError: "The sync backend is unavailable",
    });
  });
});
