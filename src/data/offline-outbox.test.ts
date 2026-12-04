import { describe, expect, it, vi } from "vitest";
import type {
  GroundworkCreateTaskOutboxPayload,
  GroundworkLifecycleEventOutboxPayload,
  GroundworkManualConnectivity,
  GroundworkNewTask,
  GroundworkOutboxRecord,
  OfflineStore,
} from "./types";
import {
  createInMemoryOfflineState,
  createInMemoryOfflineStore,
  createManualConnectivity,
} from "./offline";
import { STUB_FIXTURE_PASSWORD, createStubData } from "./stub";
import type { SupabaseDataClient, SupabaseTaskRow } from "./supabase";
import { createSupabaseData } from "./supabase";

/**
 * F-033 adapter suites: the offline outbox behaviors (§7.9) proven on BOTH
 * adapters — enqueue → local apply → pending state; record ordering; state
 * transitions; offline writes never touch the network path; durability
 * across a simulated reload. Blobs are asserted by size/mime metadata only
 * (text-only working agreement — never pixels).
 */

const TASK_INPUT: GroundworkNewTask = {
  description: "Trim the hedge by villa 4",
  photos: [
    { bytes: new Uint8Array([1, 2, 3, 4]), filename: "hedge.jpg", mime: "image/jpeg" },
  ],
};

function createPayload(record: GroundworkOutboxRecord): GroundworkCreateTaskOutboxPayload {
  if ("task" in record.payload && "createdEvent" in record.payload) {
    return record.payload;
  }
  throw new Error("expected a create-task payload");
}

function lifecyclePayload(
  record: GroundworkOutboxRecord,
): GroundworkLifecycleEventOutboxPayload {
  if ("event" in record.payload && "taskAfter" in record.payload) {
    return record.payload;
  }
  throw new Error("expected a lifecycle-event payload");
}

describe("stub adapter outbox (F-033)", () => {
  async function signedInStub(options: {
    offlineStore?: OfflineStore;
    connectivity?: GroundworkManualConnectivity;
  } = {}) {
    const layer = createStubData({
      offlineStore: options.offlineStore,
      connectivity: options.connectivity,
    });
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("stub sign-in refused a fixture user");
    return layer;
  }

  it("captures offline: the task is visible immediately and a pending create-task record queues with blob metadata", async () => {
    const layer = await signedInStub({
      connectivity: createManualConnectivity(false),
    });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [created.task],
    });
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "create-task",
      state: "pending",
      attempts: 0,
    });
    const payload = createPayload(records[0]);
    expect(payload.task.id).toBe(created.task.id);
    expect(payload.task.description).toBe(TASK_INPUT.description);
    expect(payload.createdEvent.type).toBe("created");
    expect(records[0].blobRefs).toEqual([
      {
        ref: expect.any(String),
        filename: "hedge.jpg",
        mime: "image/jpeg",
        size: 4,
      },
    ]);
  });

  it("queues transitions after their capture in enqueue order, carrying the task state after each", async () => {
    const layer = await signedInStub();
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    const completed = await layer.tasks.completeTask(created.task.id, {
      note: "Hedge trimmed",
      photos: [
        { bytes: new Uint8Array([5, 6]), filename: "done.jpg", mime: "image/png" },
      ],
    });
    if (!completed.ok) throw new Error("completeTask refused an owned task");
    const records = await layer.offline.listRecords();
    expect(records.map((record) => record.kind)).toEqual([
      "create-task",
      "lifecycle-event",
      "lifecycle-event",
    ]);
    expect(records.every((record) => record.state === "pending")).toBe(true);
    const claimedPayload = lifecyclePayload(records[1]);
    expect(claimedPayload.event.type).toBe("claimed");
    expect(claimedPayload.event.payload.ownerId).toBe(
      "gardener@groundwork.test",
    );
    expect(claimedPayload.taskAfter.status).toBe("assigned");
    const completedPayload = lifecyclePayload(records[2]);
    expect(completedPayload.event.payload.note).toBe("Hedge trimmed");
    expect(completedPayload.event.payload.photoRefs).toHaveLength(1);
    expect(completedPayload.taskAfter.status).toBe("done");
    expect(records[2].blobRefs).toEqual([
      { ref: expect.any(String), filename: "done.jpg", mime: "image/png", size: 2 },
    ]);
    // The read model reflects every applied transition, and the events read
    // back oldest → newest (§7.4).
    await expect(layer.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: true,
      tasks: [expect.objectContaining({ status: "done" })],
    });
    await expect(layer.tasks.listTaskEvents(created.task.id)).resolves.toEqual({
      ok: true,
      events: expect.arrayContaining([
        expect.objectContaining({ type: "created" }),
        expect.objectContaining({ type: "claimed" }),
        expect.objectContaining({ type: "completed" }),
      ]),
    });
  });

  it("with connectivity down, writes still apply locally and queue (the stub has no network path to touch)", async () => {
    const connectivity = createManualConnectivity(false);
    const layer = await signedInStub({ connectivity });
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0].state).toBe("pending");
    await expect(layer.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: true,
      tasks: [expect.objectContaining({ id: created.task.id })],
    });
  });

  it("durability: outbox records, the read model, and the id sequences survive a simulated reload", async () => {
    const shared = createInMemoryOfflineState();
    const layer = await signedInStub({
      offlineStore: createInMemoryOfflineStore(shared),
      connectivity: createManualConnectivity(false),
    });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    await layer.tasks.claimTask(created.task.id);
    // Simulated reload: a second adapter instance over the SAME durable
    // store (the stub's default stays per-instance in-memory — the E2E
    // scenarios rely on a fresh stub per load).
    const reloaded = await signedInStub({
      offlineStore: createInMemoryOfflineStore(shared),
      connectivity: createManualConnectivity(false),
    });
    await expect(reloaded.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: true,
      tasks: [
        expect.objectContaining({
          id: "task-0001",
          status: "assigned",
          ownerId: "gardener@groundwork.test",
        }),
      ],
    });
    await expect(reloaded.tasks.listTaskEvents("task-0001")).resolves.toEqual({
      ok: true,
      events: [
        expect.objectContaining({ type: "created" }),
        expect.objectContaining({ type: "claimed" }),
      ],
    });
    const records = await reloaded.offline.listRecords();
    expect(records).toHaveLength(2);
    expect(records.every((record) => record.state === "pending")).toBe(true);
    // The minted-id sequences continue past the loaded records, so a
    // reloaded instance never mints a colliding id (self-contained replay).
    const again = await reloaded.tasks.createTask({ description: "Second" });
    if (!again.ok) throw new Error("createTask refused a valid task");
    expect(again.task.id).toBe("task-0002");
  });
});

/** The Supabase adapter's CONFIG (both env values present). */
const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

const PM_SESSION = {
  data: {
    session: {
      user: {
        email: "pm@groundwork.test",
        user_metadata: { display_name: "Pat Manager", role: "property-manager" },
      },
    },
  },
  error: null,
};

/** A server task row as the mock's select reads serve it. */
function serverRow(id: string): SupabaseTaskRow {
  return {
    id,
    village_key: "default",
    description: "Server task",
    photo_refs: [],
    location_source: "none",
    location_lat: null,
    location_lon: null,
    location_accuracy_m: null,
    location_note: null,
    status: "new",
    team: null,
    specialty_tags: [],
    owner_id: null,
    zone_id: null,
    schedule_id: null,
    generation_run_id: null,
    scheduled_for: null,
    resident_unit: null,
    resident_lumin_ref: null,
    resident_requester_name: null,
    created_by: "gardener@groundwork.test",
    created_at: "2026-12-01T10:00:00.000Z",
  };
}

/** Minimal deterministic client mock: enough for the M4 offline paths. */
function mockClient(
  options: {
    uploadError?: { message: string } | null;
    insertError?: { message: string } | null;
    eventInsertError?: { message: string } | null;
    updateError?: { message: string } | null;
    rows?: SupabaseTaskRow[] | null;
  } = {},
) {
  const upload = vi.fn(() =>
    Promise.resolve({ data: { path: "default/task/1-photo.jpg" }, error: options.uploadError ?? null }),
  );
  const insert = vi.fn(() =>
    Promise.resolve({ error: options.insertError ?? null }),
  );
  const eventInsert = vi.fn(() =>
    Promise.resolve({ error: options.eventInsertError ?? null }),
  );
  const updateQuery = {
    eq: () => updateQuery,
    then: (
      onFulfilled: (value: { error: { message: string } | null }) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) =>
      Promise.resolve({ error: options.updateError ?? null }).then(
        onFulfilled,
        onRejected,
      ),
  };
  const update = vi.fn(() => updateQuery);
  const selectQuery = {
    eq: () => selectQuery,
    order: () => selectQuery,
    limit: () => selectQuery,
    then: (
      onFulfilled: (value: {
        data: SupabaseTaskRow[] | null;
        error: null;
      }) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) =>
      Promise.resolve({ data: options.rows ?? null, error: null }).then(
        onFulfilled,
        onRejected,
      ),
  };
  const eventsSelectQuery = {
    eq: () => eventsSelectQuery,
    order: () => eventsSelectQuery,
    then: (
      onFulfilled: (value: { data: unknown[] | null; error: null }) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) =>
      Promise.resolve({ data: null, error: null }).then(onFulfilled, onRejected),
  };
  const from = vi.fn((table: string) =>
    table === "task_events"
      ? { insert: eventInsert, select: () => eventsSelectQuery }
      : { insert, select: () => selectQuery, update },
  );
  const client = {
    auth: {
      signInWithPassword: vi.fn(() => Promise.resolve(PM_SESSION)),
      signOut: vi.fn(() => Promise.resolve({ error: null })),
      getSession: vi.fn(() => Promise.resolve(PM_SESSION)),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: vi.fn(() => ({ upload })) },
  } as unknown as SupabaseDataClient;
  return { client, upload, insert, eventInsert, update, from };
}

describe("supabase adapter outbox (F-033)", () => {
  interface LayerOptions {
    connectivity?: GroundworkManualConnectivity;
    offlineStore?: OfflineStore;
    mock?: Parameters<typeof mockClient>[0];
  }

  function supabaseLayer(options: LayerOptions = {}) {
    const mock = mockClient(options.mock);
    const layer = createSupabaseData(CONFIG, {
      createClient: () => mock.client,
      offlineStore: options.offlineStore,
      connectivity: options.connectivity,
    });
    return { layer, mock };
  }

  it("offline capture: visible in the local read model, a pending record with blob metadata, and the network path is never touched", async () => {
    const { layer, mock } = supabaseLayer({
      connectivity: createManualConnectivity(false),
    });
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [created.task],
    });
    // §7.9 (F-033): with connectivity down no request leaves the device —
    // auth.getSession is the local session read, everything else (storage
    // upload, table inserts) is the network path and stays untouched.
    expect(mock.from).not.toHaveBeenCalled();
    expect(mock.upload).not.toHaveBeenCalled();
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "create-task",
      state: "pending",
      attempts: 0,
    });
    const payload = createPayload(records[0]);
    expect(payload.task.id).toBe(created.task.id);
    expect(payload.createdEvent.type).toBe("created");
    expect(records[0].blobRefs).toEqual([
      { ref: expect.any(String), filename: "hedge.jpg", mime: "image/jpeg", size: 4 },
    ]);
    // Offline photoRefs point at the durable blob refs; the flush (F-035)
    // uploads the bytes and substitutes the real storage paths.
    expect(created.task.photoRefs).toEqual([records[0].blobRefs?.[0]?.ref]);
  });

  it("offline transitions apply locally and queue; an unseen task refuses not-found", async () => {
    const { layer, mock } = supabaseLayer({
      connectivity: createManualConnectivity(false),
    });
    // The local model only knows what it has read or applied.
    await expect(layer.tasks.claimTask("task-unseen")).resolves.toMatchObject({
      ok: false,
      reason: "not-found",
    });
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    expect(claimed.task.status).toBe("assigned");
    expect(claimed.task.ownerId).toBe("pm@groundwork.test");
    const records = await layer.offline.listRecords();
    expect(records.map((record) => record.kind)).toEqual([
      "create-task",
      "lifecycle-event",
    ]);
    expect(records.every((record) => record.state === "pending")).toBe(true);
    const payload = lifecyclePayload(records[1]);
    expect(payload.event.type).toBe("claimed");
    expect(payload.taskAfter.status).toBe("assigned");
    // Still no network: both writes were local + queued.
    expect(mock.from).not.toHaveBeenCalled();
    await expect(layer.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: true,
      tasks: [expect.objectContaining({ status: "assigned" })],
    });
  });

  it("online success: records are enqueued pending and marked synced; the local model serves them offline", async () => {
    const connectivity = createManualConnectivity(true);
    const { layer } = supabaseLayer({
      connectivity,
      // The read the claim's readTaskRow performs (mock ignores filters).
      mock: { rows: [serverRow("seed-1")] },
    });
    const created = await layer.tasks.createTask({ description: "Online" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    let records = await layer.offline.listRecords();
    expect(records.map((record) => record.state)).toEqual([
      "synced",
      "synced",
    ]);
    expect(records[0].attempts).toBe(0);
    expect(createPayload(records[0]).task.id).toBe(created.task.id);
    // Going offline, the applied read model still serves the tasks.
    connectivity.setOnline(false);
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: expect.arrayContaining([
        expect.objectContaining({ status: "assigned" }),
        expect.objectContaining({ id: created.task.id, status: "new" }),
      ]),
    });
    await expect(layer.tasks.listTaskEvents(created.task.id)).resolves.toEqual({
      ok: true,
      events: [expect.objectContaining({ type: "created" })],
    });
    records = await layer.offline.listRecords();
    expect(records).toHaveLength(2);
    expect(lifecyclePayload(records[1]).event.type).toBe("claimed");
  });

  it("online failure: the record queues failed with attempts and lastError, the result stays unavailable, and the read model is untouched", async () => {
    const connectivity = createManualConnectivity(true);
    const { layer } = supabaseLayer({
      connectivity,
      mock: { insertError: { message: "boom" } },
    });
    await expect(
      layer.tasks.createTask({ description: "Doomed" }),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task: boom",
    });
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "create-task",
      state: "failed",
      attempts: 1,
      lastError: "Could not save the task: boom",
    });
    expect(createPayload(records[0]).task.description).toBe("Doomed");
    // The caller was told unavailable, so nothing was applied locally; the
    // flush (F-035) retries the record and applies it on success.
    connectivity.setOnline(false);
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("durability: offline captures and their records survive a simulated reload", async () => {
    const shared = createInMemoryOfflineState();
    const first = supabaseLayer({
      connectivity: createManualConnectivity(false),
      offlineStore: createInMemoryOfflineStore(shared),
    });
    const created = await first.layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    // Simulated reload: a second adapter over the SAME durable store.
    const reloaded = supabaseLayer({
      connectivity: createManualConnectivity(false),
      offlineStore: createInMemoryOfflineStore(shared),
    });
    await expect(reloaded.layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [created.task],
    });
    const records = await reloaded.layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0].state).toBe("pending");
    expect(records[0].blobRefs).toEqual([
      { ref: expect.any(String), filename: "hedge.jpg", mime: "image/jpeg", size: 4 },
    ]);
  });

  it("hydration: online reads feed the offline model; pending local work stays visible offline and yields to server rows online", async () => {
    const connectivity = createManualConnectivity(true);
    const { layer } = supabaseLayer({
      connectivity,
      mock: { rows: [serverRow("server-1")] },
    });
    const online = await layer.tasks.listRecentTasks(10);
    if (!online.ok) throw new Error("listRecentTasks refused a valid list");
    expect(online.tasks.map((task) => task.id)).toEqual(["server-1"]);
    // Capture offline, then return online: the reconnect fires the flush
    // (F-035) — the pending capture replays against the backend and ends
    // synced, while the online read keeps reporting the (mocked) server
    // rows as-is.
    connectivity.setOnline(false);
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    await expect(layer.offline.listRecords()).resolves.toEqual([
      expect.objectContaining({ state: "pending", kind: "create-task" }),
    ]);
    connectivity.setOnline(true);
    await vi.waitFor(async () => {
      const records = await layer.offline.listRecords();
      expect(records).toEqual([
        expect.objectContaining({ state: "synced", kind: "create-task" }),
      ]);
    });
    const onlineAgain = await layer.tasks.listRecentTasks(10);
    if (!onlineAgain.ok) throw new Error("listRecentTasks refused a valid list");
    expect(onlineAgain.tasks.map((task) => task.id)).toEqual(["server-1"]);
    // Offline, the local read model serves both — the hydrated server rows
    // plus the flushed capture, newest first.
    connectivity.setOnline(false);
    const offline = await layer.tasks.listRecentTasks(10);
    if (!offline.ok) throw new Error("listRecentTasks refused a valid list");
    expect(offline.tasks.map((task) => task.id)).toEqual([
      created.task.id,
      "server-1",
    ]);
  });
});
