import { describe, expect, it, vi } from "vitest";
import { createInMemoryOfflineStore, createManualConnectivity } from "./offline";
import type {
  SupabaseDataClient,
  SupabaseAuthSession,
  SupabaseTaskEventRow,
  SupabaseTaskEventsInsert,
  SupabaseTaskRow,
  SupabaseTasksInsert,
  SupabaseTaskEventsSelectQuery,
  SupabaseTasksSelectQuery,
  SupabaseTasksUpdateQuery,
} from "./supabase";
import { createSupabaseData } from "./supabase";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkNewTask } from "./types";

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

/** Per-test behavior overrides for the tasks-path mocks. */
interface MockTaskOptions {
  upload?: { data: { path: string } | null; error: { message: string } | null };
  insertError?: { message: string } | null;
  rows?: SupabaseTaskRow[];
  selectError?: { message: string } | null;
  /** Lifecycle mutation writes (F-021). */
  updateError?: { message: string } | null;
  eventInsertError?: { message: string } | null;
  eventsRows?: SupabaseTaskEventRow[];
  eventsSelectError?: { message: string } | null;
}

/** Deterministic mock client (no network) with per-test behavior overrides. */
function mockClient(
  options: {
    signIn?: {
      data: { session: SupabaseAuthSession | null };
      error: { message: string; status?: number } | null;
    };
    getSession?: {
      data: { session: SupabaseAuthSession | null };
      error: { message: string; status?: number } | null;
    };
    throwOnSignIn?: unknown;
    tasks?: MockTaskOptions;
  } = {},
) {
  const callbacks: Array<
    (event: string, session: SupabaseAuthSession | null) => void
  > = [];
  const unsubscribe = vi.fn();
  const signInWithPassword = vi.fn(() => {
    if (options.throwOnSignIn) return Promise.reject(options.throwOnSignIn);
    return Promise.resolve(
      options.signIn ?? { data: { session: null }, error: null },
    );
  });
  const signOut = vi.fn(() => Promise.resolve({ error: null }));
  type UploadFn = (
    path: string,
    body: Uint8Array,
    opts?: { contentType?: string },
  ) => Promise<{
    data: { path: string } | null;
    error: { message: string } | null;
  }>;
  type InsertFn = (row: SupabaseTasksInsert) => Promise<{
    error: { message: string } | null;
  }>;
  const upload = vi.fn<UploadFn>(() =>
    Promise.resolve(
      options.tasks?.upload ?? {
        data: { path: "default/task/1-photo.jpg" },
        error: null,
      },
    ),
  );
  const insert = vi.fn<InsertFn>(() =>
    Promise.resolve({ error: options.tasks?.insertError ?? null }),
  );
  const tasksSelectResult = {
    data: options.tasks?.rows ?? null,
    error: options.tasks?.selectError ?? null,
  };
  const selectQuery: SupabaseTasksSelectQuery = {
    eq: vi.fn(() => selectQuery),
    order: vi.fn(() => selectQuery),
    limit: vi.fn(() => selectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(tasksSelectResult).then(onFulfilled, onRejected),
  };
  const select = vi.fn(() => selectQuery);
  type UpdateFn = (
    row: Partial<SupabaseTasksInsert>,
  ) => SupabaseTasksUpdateQuery;
  const updateResult = { error: options.tasks?.updateError ?? null };
  const updateQuery: SupabaseTasksUpdateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(updateResult).then(onFulfilled, onRejected),
  };
  const update = vi.fn<UpdateFn>(() => updateQuery);
  const eventInsert = vi.fn<(row: SupabaseTaskEventsInsert) => Promise<{
    error: { message: string } | null;
  }>>(() =>
    Promise.resolve({ error: options.tasks?.eventInsertError ?? null }),
  );
  const eventsSelectResult = {
    data: options.tasks?.eventsRows ?? null,
    error: options.tasks?.eventsSelectError ?? null,
  };
  const eventsSelectQuery: SupabaseTaskEventsSelectQuery = {
    eq: vi.fn(() => eventsSelectQuery),
    order: vi.fn(() => eventsSelectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(eventsSelectResult).then(onFulfilled, onRejected),
  };
  const eventsSelect = vi.fn(() => eventsSelectQuery);
  const storageFrom = vi.fn(() => ({
    upload,
    createSignedUrl: vi.fn(async () => ({ data: null, error: null })),
  }));
  // Table dispatch: task_events serves the events table, anything else the
  // tasks table (matches the adapter's overloaded from()).
  const from = vi.fn((table: string) =>
    table === "task_events"
      ? { insert: eventInsert, select: eventsSelect }
      : { insert, select, update },
  );
  const client: SupabaseDataClient = {
    auth: {
      signInWithPassword,
      signOut,
      getSession: vi.fn(() =>
        Promise.resolve(
          options.getSession ?? { data: { session: null }, error: null },
        ),
      ),
      onAuthStateChange: vi.fn((callback) => {
        callbacks.push(callback);
        return { data: { subscription: { unsubscribe } } };
      }),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: storageFrom },
  };
  return {
    client,
    callbacks,
    unsubscribe,
    signInWithPassword,
    signOut,
    createClient: vi.fn(() => client),
    upload,
    insert,
    select,
    update,
    eventInsert,
    eventsSelect,
    eventsSelectQuery,
    updateQuery,
    from,
    storageFrom,
    selectQuery,
  };
}

function gardenerSession(): SupabaseAuthSession {
  return {
    user: {
      email: "gardener@groundwork.test",
      user_metadata: { display_name: "Gina Gardener", role: "gardening-team" },
    },
  };
}

const TASK_INPUT = {
  description: "Trim the hedge by villa 4",
  location: { source: "gps" as const, lat: 51.4, lon: -0.1 },
  resident: { unit: "Villa 4", luminRef: "LUM-123" },
};

function taskRow(overrides: Partial<SupabaseTaskRow> = {}): SupabaseTaskRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    village_key: DEFAULT_VILLAGE_KEY,
    description: "Trim the hedge by villa 4",
    photo_refs: ["default/11111111-1111-1111-1111-111111111111/1-hedge.jpg"],
    location_source: "gps",
    location_lat: 51.4,
    location_lon: -0.1,
    location_accuracy_m: 5,
    location_note: "by the gate",
    status: "new",
    team: null,
    specialty_tags: [],
    owner_id: null,
    zone_id: null,
    schedule_id: null,
    generation_run_id: null,
    scheduled_for: null,
    resident_unit: "Villa 4",
    resident_lumin_ref: null,
    resident_requester_name: null,
    created_by: "gardener@groundwork.test",
    created_at: "2026-11-30T09:00:00.000Z",
    ...overrides,
  };
}

/** A task_events row as migration 0002 stores it (F-021). */
function eventRow(overrides: Partial<SupabaseTaskEventRow> = {}): SupabaseTaskEventRow {
  return {
    id: "aaaaaaaa-0000-0000-0000-000000000001",
    task_id: "11111111-1111-1111-1111-111111111111",
    village_key: DEFAULT_VILLAGE_KEY,
    type: "created",
    actor_id: "gardener@groundwork.test",
    at: "2026-11-30T09:00:00.000Z",
    payload: { description: "Trim the hedge by villa 4" },
    ...overrides,
  };
}

describe("supabase tasks adapter (F-007, mocked client)", () => {
  const CONFIG = {
    supabaseUrl: "https://example.supabase.co",
    supabaseAnonKey: "anon-key",
  };

  function signedInLayer(taskOptions: MockTaskOptions = {}) {
    const mock = mockClient({
      getSession: { data: { session: gardenerSession() }, error: null },
      tasks: taskOptions,
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    return { layer, mock };
  }

  it("creates a task: uploads each photo, then inserts a village-scoped row", async () => {
    const { layer, mock } = signedInLayer();
    const result = await layer.tasks.createTask({
      ...TASK_INPUT,
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "hedge.jpg", mime: "image/jpeg" },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.storageFrom).toHaveBeenCalledWith("task-photos");
    const path = mock.upload.mock.calls[0]?.[0];
    expect(path).toMatch(/^default\/[\w-]+\/1-hedge\.jpg$/);
    expect(mock.upload.mock.calls[0]?.[1]).toEqual(new Uint8Array([1, 2, 3]));
    expect(mock.upload.mock.calls[0]?.[2]).toEqual({ contentType: "image/jpeg" });
    expect(mock.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        village_key: "default",
        description: "Trim the hedge by villa 4",
        photo_refs: [path],
        location_source: "gps",
        location_lat: 51.4,
        location_lon: -0.1,
        location_accuracy_m: null,
        location_note: null,
        status: "new",
        resident_unit: "Villa 4",
        resident_lumin_ref: "LUM-123",
        resident_requester_name: null,
        created_by: "gardener@groundwork.test",
      }),
    );
    const row = mock.insert.mock.calls[0]?.[0];
    expect(result.task.photoRefs).toEqual(row?.photo_refs);
    expect(result.task).toMatchObject({
      villageKey: "default",
      description: "Trim the hedge by villa 4",
      location: { source: "gps", lat: 51.4, lon: -0.1 },
      status: "new",
      resident: { unit: "Villa 4", luminRef: "LUM-123" },
      createdBy: "gardener@groundwork.test",
    });
    expect(result.task.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("refuses signed-out callers before any network call", async () => {
    const mock = mockClient({ getSession: { data: { session: null }, error: null } });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const created = await layer.tasks.createTask(TASK_INPUT);
    expect(created).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to capture tasks",
    });
    const listed = await layer.tasks.listRecentTasks(10);
    expect(listed).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see recent tasks",
    });
    expect(mock.upload).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.selectQuery.eq).not.toHaveBeenCalled();
  });

  it("refuses the same invalid input as the stub, touching no storage or table", async () => {
    const badInputs: GroundworkNewTask[] = [
      { description: "   " },
      { description: "a".repeat(2001) },
      {
        description: "x",
        photos: [
          { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([1]), filename: "b.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([1]), filename: "c.jpg", mime: "image/jpeg" },
        ],
      },
      {
        description: "x",
        photos: [{ bytes: new Uint8Array([1]), filename: "a.gif", mime: "image/gif" }],
      },
      {
        description: "x",
        location: { source: "manual" as const, note: "n".repeat(501) },
      },
      {
        description: "x",
        resident: { unit: "u".repeat(201) },
      },
      {
        description: "x",
        location: { source: "gps" as const, lat: Number.NaN, lon: 0 },
      },
      // F-010: out-of-range coordinate bounds are refused before any call.
      {
        description: "x",
        location: { source: "gps" as const, lat: 90.000001, lon: 0 },
      },
      {
        description: "x",
        location: { source: "gps" as const, lat: 0, lon: -180.000001 },
      },
    ];
    for (const badInput of badInputs) {
      const { layer, mock } = signedInLayer();
      const result = await layer.tasks.createTask(badInput);
      expect(result).toMatchObject({ ok: false, reason: "invalid-input" });
      expect(mock.upload).not.toHaveBeenCalled();
      expect(mock.insert).not.toHaveBeenCalled();
    }
  });

  it("accepts boundary-valid input: 2000-char description and exactly 2 photos reach the table (gv-tester)", async () => {
    const { layer, mock } = signedInLayer();
    const result = await layer.tasks.createTask({
      description: "a".repeat(2000),
      photos: [
        { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
        { bytes: new Uint8Array([2]), filename: "b.png", mime: "image/png" },
      ],
    });
    expect(result.ok).toBe(true);
    expect(mock.upload).toHaveBeenCalledTimes(2);
    expect(mock.insert).toHaveBeenCalledTimes(1);
    const row = mock.insert.mock.calls[0]?.[0];
    expect(row?.description).toHaveLength(2000);
    expect(row?.photo_refs).toHaveLength(2);
  });

  it("lists village-scoped rows newest-first via the ordered query", async () => {
    const { layer, mock } = signedInLayer({
      rows: [taskRow(), taskRow({ id: "22222222-2222-2222-2222-222222222222" })],
    });
    const listed = await layer.tasks.listRecentTasks(5);
    expect(listed.ok).toBe(true);
    expect(mock.selectQuery.eq).toHaveBeenCalledWith("village_key", "default");
    expect(mock.selectQuery.order).toHaveBeenCalledWith("created_at", {
      ascending: false,
    });
    expect(mock.selectQuery.limit).toHaveBeenCalledWith(5);
    if (!listed.ok) return;
    expect(listed.tasks).toHaveLength(2);
    expect(listed.tasks[0]).toEqual({
      id: "11111111-1111-1111-1111-111111111111",
      villageKey: "default",
      description: "Trim the hedge by villa 4",
      photoRefs: ["default/11111111-1111-1111-1111-111111111111/1-hedge.jpg"],
      location: {
        source: "gps",
        lat: 51.4,
        lon: -0.1,
        accuracyM: 5,
        note: "by the gate",
      },
      status: "new",
      resident: { unit: "Villa 4" },
      createdBy: "gardener@groundwork.test",
      createdAt: "2026-11-30T09:00:00.000Z",
    });
  });

  it("maps a minimal row: null resident/location columns collapse", async () => {
    const { layer } = signedInLayer({
      rows: [
        taskRow({
          photo_refs: null,
          location_source: null,
          location_lat: null,
          location_lon: null,
          location_accuracy_m: null,
          location_note: null,
          resident_unit: null,
          created_at: "2026-11-30T09:00:00.000Z",
        }),
      ],
    });
    const listed = await layer.tasks.listRecentTasks(1);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks[0].photoRefs).toEqual([]);
    expect(listed.tasks[0].location).toEqual({ source: "none" });
    expect(listed.tasks[0].resident).toBeUndefined();
  });

  it("maps a storage-upload failure to unavailable and inserts nothing", async () => {
    const { layer, mock } = signedInLayer({
      upload: { data: null, error: { message: "bucket missing" } },
    });
    const result = await layer.tasks.createTask({
      ...TASK_INPUT,
      photos: [{ bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" }],
    });
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the photo: bucket missing",
    });
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it("maps an insert failure to unavailable", async () => {
    const { layer } = signedInLayer({ insertError: { message: "rls denied" } });
    const result = await layer.tasks.createTask(TASK_INPUT);
    expect(result).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task: rls denied",
    });
  });
});

describe("supabase task lifecycle (F-021, mocked client)", () => {
  const TASK_ID = "11111111-1111-1111-1111-111111111111";
  const GARDENER = "gardener@groundwork.test";
  const LAWN = "lawn@groundwork.test";

  function sessionFor(
    role: string,
    email = GARDENER,
  ): SupabaseAuthSession {
    return {
      user: {
        email,
        user_metadata: { display_name: "Staff", role },
      },
    };
  }

  function layerFor(
    role: string,
    taskOptions: MockTaskOptions = {},
    email = GARDENER,
  ) {
    const mock = mockClient({
      getSession: { data: { session: sessionFor(role, email) }, error: null },
      tasks: taskOptions,
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    return { layer, mock };
  }

  it("creates a task with a created event after the row insert", async () => {
    const { layer, mock } = layerFor("gardening-team");
    const result = await layer.tasks.createTask(TASK_INPUT);
    expect(result.ok).toBe(true);
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: mock.insert.mock.calls[0]?.[0].id,
        village_key: "default",
        type: "created",
        actor_id: GARDENER,
        payload: { description: "Trim the hedge by villa 4" },
      }),
    );
    expect(mock.eventInsert.mock.invocationCallOrder[0]).toBeGreaterThan(
      mock.insert.mock.invocationCallOrder[0],
    );
  });

  it("maps a created-event failure to unavailable after the row insert", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      eventInsertError: { message: "events rls denied" },
    });
    const result = await layer.tasks.createTask(TASK_INPUT);
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task event: events rls denied",
    });
    expect(mock.insert).toHaveBeenCalledTimes(1);
  });

  it("claims a new task: event first, then the status/owner update", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow()],
    });
    const result = await layer.tasks.claimTask(TASK_ID);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "assigned", ownerId: GARDENER },
    });
    if (!result.ok) throw new Error("claimTask refused a valid claim");
    expect(result.task.team).toBeUndefined();
    expect(result.task.specialtyTags).toBeUndefined();
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "claimed",
        actor_id: GARDENER,
        payload: { ownerId: GARDENER },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({ status: "assigned", owner_id: GARDENER });
    expect(mock.eventInsert.mock.invocationCallOrder[0]).toBeLessThan(
      mock.update.mock.invocationCallOrder[0],
    );
    expect(mock.updateQuery.eq).toHaveBeenCalledWith("id", TASK_ID);
    expect(mock.updateQuery.eq).toHaveBeenCalledWith("village_key", "default");
  });

  it("refuses to claim an owned or done task without any write", async () => {
    for (const status of ["assigned", "done"] as const) {
      const { layer, mock } = layerFor("lawn-team", {
        rows: [taskRow({ status, owner_id: GARDENER })],
      });
      const result = await layer.tasks.claimTask(TASK_ID);
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid-input",
        message:
          status === "done"
            ? "A done task cannot be claimed"
            : "This task is already claimed or assigned",
      });
      expect(mock.update).not.toHaveBeenCalled();
      expect(mock.eventInsert).not.toHaveBeenCalled();
    }
  });

  it("refuses signed-out lifecycle callers before any network call", async () => {
    const mock = mockClient({ getSession: { data: { session: null }, error: null } });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const results = [
      await layer.tasks.listQueues(),
      await layer.tasks.claimTask(TASK_ID),
      await layer.tasks.assignTask(TASK_ID, LAWN),
      await layer.tasks.releaseTask(TASK_ID),
      await layer.tasks.completeTask(TASK_ID),
      await layer.tasks.updateTaskTags(TASK_ID, { team: "lawn" }),
      await layer.tasks.listTaskEvents(TASK_ID),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("unauthorized");
    }
    expect(mock.from).not.toHaveBeenCalled();
    expect(mock.storageFrom).not.toHaveBeenCalled();
  });

  it("refuses every lifecycle mutation for an unknown task with not-found", async () => {
    const { layer, mock } = layerFor("property-manager", { rows: [] });
    const results = [
      await layer.tasks.claimTask(TASK_ID),
      await layer.tasks.assignTask(TASK_ID, LAWN),
      await layer.tasks.releaseTask(TASK_ID),
      await layer.tasks.completeTask(TASK_ID),
      await layer.tasks.updateTaskTags(TASK_ID, { team: "lawn" }),
      await layer.tasks.listTaskEvents(TASK_ID),
    ];
    for (const result of results) {
      expect(result).toMatchObject({ ok: false, reason: "not-found" });
    }
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.eventInsert).not.toHaveBeenCalled();
  });

  it("assigns by the PM from new and re-assigns an owned task", async () => {
    for (const status of ["new", "assigned"] as const) {
      const { layer, mock } = layerFor("property-manager", {
        rows: [taskRow({ status, owner_id: status === "assigned" ? GARDENER : null })],
      }, "pm@groundwork.test");
      const result = await layer.tasks.assignTask(TASK_ID, LAWN);
      expect(result).toMatchObject({
        ok: true,
        task: { status: "assigned", ownerId: LAWN },
      });
      expect(mock.eventInsert).toHaveBeenCalledWith(
        expect.objectContaining({ type: "assigned", actor_id: "pm@groundwork.test" }),
      );
      expect(mock.update).toHaveBeenCalledWith({
        status: "assigned",
        owner_id: LAWN,
      });
    }
  });

  it("refuses assignment by non-PM roles (gardener and lawn) before any call", async () => {
    for (const role of ["gardening-team", "lawn-team"]) {
      const { layer, mock } = layerFor(role, { rows: [taskRow()] });
      const result = await layer.tasks.assignTask(TASK_ID, LAWN);
      expect(result).toMatchObject({
        ok: false,
        reason: "unauthorized",
        message: "Only the property manager can assign tasks",
      });
      expect(mock.from).not.toHaveBeenCalled();
    }
  });

  it("refuses an assignee-less assignment and a done-task assignment before any write", async () => {
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow({ status: "done", owner_id: GARDENER })],
    }, "pm@groundwork.test");
    await expect(layer.tasks.assignTask(TASK_ID, "   ")).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Choose a staff member to assign",
    });
    await expect(layer.tasks.assignTask(TASK_ID, LAWN)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "A done task cannot be assigned",
    });
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.eventInsert).not.toHaveBeenCalled();
  });

  it("releases an owned task by the owner, and by the PM when not the owner", async () => {
    const ownerLayer = layerFor("gardening-team", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    });
    const ownerResult = await ownerLayer.layer.tasks.releaseTask(TASK_ID);
    expect(ownerResult).toMatchObject({
      ok: true,
      task: { status: "new" },
    });
    if (!ownerResult.ok) throw new Error("releaseTask refused a valid release");
    expect(ownerResult.task.ownerId).toBeUndefined();
    expect(ownerLayer.mock.update).toHaveBeenCalledWith({
      status: "new",
      owner_id: null,
    });
    expect(ownerLayer.mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "released",
        actor_id: GARDENER,
        payload: { previousOwnerId: GARDENER },
      }),
    );
    const pmLayer = layerFor("property-manager", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    }, "pm@groundwork.test");
    await expect(pmLayer.layer.tasks.releaseTask(TASK_ID)).resolves.toMatchObject({
      ok: true,
      task: { status: "new" },
    });
  });

  it("refuses release by other staff and on a task that is not owned", async () => {
    const staffLayer = layerFor("lawn-team", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    }, LAWN);
    await expect(staffLayer.layer.tasks.releaseTask(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Only the task's owner or the property manager can release it",
    });
    expect(staffLayer.mock.update).not.toHaveBeenCalled();
    expect(staffLayer.mock.eventInsert).not.toHaveBeenCalled();
    const unownedLayer = layerFor("property-manager", {
      rows: [taskRow()],
    }, "pm@groundwork.test");
    await expect(unownedLayer.layer.tasks.releaseTask(TASK_ID)).resolves.toMatchObject(
      { ok: false, reason: "invalid-input" },
    );
    expect(unownedLayer.mock.update).not.toHaveBeenCalled();
  });

  it("completes by the owner: photos upload, the completed event carries actor + note + refs (§7.5)", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    });
    const result = await layer.tasks.completeTask(TASK_ID, {
      note: "Hedge trimmed",
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "after.jpg", mime: "image/jpeg" },
      ],
    });
    expect(result).toMatchObject({ ok: true, task: { status: "done" } });
    expect(mock.storageFrom).toHaveBeenCalledWith("task-photos");
    expect(mock.upload.mock.calls[0]?.[0]).toBe(
      `default/${TASK_ID}/done/1-after.jpg`,
    );
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "completed",
        actor_id: GARDENER,
        payload: {
          note: "Hedge trimmed",
          photoRefs: [`default/${TASK_ID}/done/1-after.jpg`],
        },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({ status: "done" });
  });

  it("completes photo-less by the PM when not the owner (photo encouraged, not blocking)", async () => {
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    }, "pm@groundwork.test");
    const result = await layer.tasks.completeTask(TASK_ID);
    expect(result).toMatchObject({ ok: true, task: { status: "done" } });
    expect(mock.upload).not.toHaveBeenCalled();
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "completed",
        actor_id: "pm@groundwork.test",
        payload: { photoRefs: [] },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({ status: "done" });
  });

  it("refuses completion by other staff, on a new task, and re-completion of a done task", async () => {
    const staffLayer = layerFor("lawn-team", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    }, LAWN);
    await expect(staffLayer.layer.tasks.completeTask(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Only the task's owner or the property manager can mark it done",
    });
    expect(staffLayer.mock.update).not.toHaveBeenCalled();
    expect(staffLayer.mock.eventInsert).not.toHaveBeenCalled();
    const newLayer = layerFor("gardening-team", { rows: [taskRow()] });
    await expect(newLayer.layer.tasks.completeTask(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Claim or assign the task before completing it",
    });
    const doneLayer = layerFor("gardening-team", {
      rows: [taskRow({ status: "done", owner_id: GARDENER })],
    });
    await expect(doneLayer.layer.tasks.completeTask(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "This task is already done",
    });
  });

  it("applies the capture photo rules to completion photos before any upload or write", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
    });
    await expect(
      layer.tasks.completeTask(TASK_ID, {
        photos: [{ bytes: new Uint8Array([1]), filename: "a.gif", mime: "image/gif" }],
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Photos must be JPEG, PNG, or WebP",
    });
    await expect(
      layer.tasks.completeTask(TASK_ID, {
        photos: [
          { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([2]), filename: "b.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([3]), filename: "c.jpg", mime: "image/jpeg" },
        ],
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Attach at most 2 photos",
    });
    expect(mock.upload).not.toHaveBeenCalled();
    expect(mock.eventInsert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("updates tags by the PM: replaces, clears, and records a tagged event with the full new state", async () => {
    const setLayer = layerFor("property-manager", {
      rows: [taskRow()],
    }, "pm@groundwork.test");
    const setResult = await setLayer.layer.tasks.updateTaskTags(TASK_ID, {
      team: "gardening",
      specialtyTags: ["irrigation"],
    });
    expect(setResult).toMatchObject({
      ok: true,
      task: { team: "gardening", specialtyTags: ["irrigation"] },
    });
    expect(setLayer.mock.update).toHaveBeenCalledWith({
      team: "gardening",
      specialty_tags: ["irrigation"],
    });
    expect(setLayer.mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tagged",
        payload: { team: "gardening", specialtyTags: ["irrigation"] },
      }),
    );
    const clearLayer = layerFor("property-manager", {
      rows: [taskRow({ team: "gardening", specialty_tags: ["irrigation"] })],
    }, "pm@groundwork.test");
    const clearResult = await clearLayer.layer.tasks.updateTaskTags(TASK_ID, {
      team: null,
      specialtyTags: [],
    });
    expect(clearResult).toMatchObject({ ok: true });
    if (!clearResult.ok) throw new Error("updateTaskTags refused a valid correction");
    expect(clearResult.task.team).toBeUndefined();
    expect(clearResult.task.specialtyTags).toBeUndefined();
    expect(clearLayer.mock.update).toHaveBeenCalledWith({
      team: null,
      specialty_tags: [],
    });
  });

  it("refuses tag updates by non-PM roles and invalid tag input before any call", async () => {
    const staffLayer = layerFor("gardening-team", { rows: [taskRow()] });
    await expect(
      staffLayer.layer.tasks.updateTaskTags(TASK_ID, { team: "lawn" }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can change task tags",
    });
    expect(staffLayer.mock.from).not.toHaveBeenCalled();
    const pmLayer = layerFor("property-manager", { rows: [taskRow()] }, "pm@groundwork.test");
    for (const badUpdate of [
      {},
      { team: "plumbing" as never },
      { specialtyTags: ["   "] },
    ]) {
      await expect(pmLayer.layer.tasks.updateTaskTags(TASK_ID, badUpdate)).resolves.toMatchObject(
        { ok: false, reason: "invalid-input" },
      );
    }
    expect(pmLayer.mock.update).not.toHaveBeenCalled();
    expect(pmLayer.mock.eventInsert).not.toHaveBeenCalled();
  });

  it("refuses a mutation whose event insert fails before the status update (event-first, §7.4)", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow()],
      eventInsertError: { message: "events rls denied" },
    });
    await expect(layer.tasks.claimTask(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task event: events rls denied",
    });
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("maps a status-update failure to unavailable (the event already landed, §7.5)", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow()],
      updateError: { message: "update rls denied" },
    });
    await expect(layer.tasks.claimTask(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not update the task: update rls denied",
    });
    expect(mock.eventInsert).toHaveBeenCalledTimes(1);
  });

  it("lists queues village-scoped, oldest-first, with client-side team/specialty/done filtering (D4)", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [
        taskRow({ id: TASK_ID, created_at: "2026-11-30T09:00:00.000Z" }),
        taskRow({
          id: "22222222-2222-2222-2222-222222222222",
          status: "done",
          owner_id: GARDENER,
          created_at: "2026-11-30T09:01:00.000Z",
        }),
        taskRow({
          id: "33333333-3333-3333-3333-333333333333",
          team: "lawn",
          created_at: "2026-11-30T09:02:00.000Z",
        }),
        taskRow({
          id: "44444444-4444-4444-4444-444444444444",
          team: "gardening",
          specialty_tags: ["roses"],
          created_at: "2026-11-30T09:03:00.000Z",
        }),
      ],
    });
    const queues = await layer.tasks.listQueues();
    expect(queues).toMatchObject({
      ok: true,
      // Default view: oldest-unfinished-first, the done task excluded.
      tasks: [
        expect.objectContaining({ id: TASK_ID }),
        expect.objectContaining({ id: "33333333-3333-3333-3333-333333333333" }),
        expect.objectContaining({ id: "44444444-4444-4444-4444-444444444444" }),
      ],
    });
    if (!queues.ok) throw new Error("listQueues refused a valid list");
    expect(queues.tasks.map((task) => task.team)).toEqual([
      undefined,
      "lawn",
      "gardening",
    ]);
    expect(mock.selectQuery.order).toHaveBeenCalledWith("created_at", {
      ascending: true,
    });
    expect(mock.selectQuery.eq).toHaveBeenCalledWith("village_key", "default");
    const untagged = await layer.tasks.listQueues({ team: "untagged" });
    if (!untagged.ok) throw new Error("listQueues refused a valid list");
    expect(untagged.tasks.map((task) => task.id)).toEqual([TASK_ID]);
    const lawn = await layer.tasks.listQueues({ team: "lawn" });
    if (!lawn.ok) throw new Error("listQueues refused a valid list");
    expect(lawn.tasks.map((task) => task.id)).toEqual([
      "33333333-3333-3333-3333-333333333333",
    ]);
    const roses = await layer.tasks.listQueues({ specialtyTag: "roses" });
    if (!roses.ok) throw new Error("listQueues refused a valid list");
    expect(roses.tasks.map((task) => task.id)).toEqual([
      "44444444-4444-4444-4444-444444444444",
    ]);
    const withDone = await layer.tasks.listQueues({ includeDone: true });
    if (!withDone.ok) throw new Error("listQueues refused a valid list");
    expect(withDone.tasks).toHaveLength(4);
  });

  it("lists the full event history oldest → newest and maps rows to seam events", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow()],
      eventsRows: [
        eventRow(),
        eventRow({
          id: "aaaaaaaa-0000-0000-0000-000000000002",
          type: "claimed",
          at: "2026-11-30T09:05:00.000Z",
          payload: { ownerId: GARDENER },
        }),
      ],
    });
    const listed = await layer.tasks.listTaskEvents(TASK_ID);
    expect(listed).toMatchObject({ ok: true });
    if (!listed.ok) return;
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "claimed",
    ]);
    expect(listed.events[1]).toMatchObject({
      taskId: TASK_ID,
      actorId: GARDENER,
      at: "2026-11-30T09:05:00.000Z",
      payload: { ownerId: GARDENER },
    });
    expect(mock.eventsSelectQuery.eq).toHaveBeenCalledWith("task_id", TASK_ID);
    expect(mock.eventsSelectQuery.eq).toHaveBeenCalledWith("village_key", "default");
    expect(mock.eventsSelectQuery.order).toHaveBeenCalledWith("seq", {
      ascending: true,
    });
  });

  it("maps a history-read failure to unavailable", async () => {
    const { layer } = layerFor("gardening-team", {
      rows: [taskRow()],
      eventsSelectError: { message: "events down" },
    });
    await expect(layer.tasks.listTaskEvents(TASK_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not load the task history: events down",
    });
  });

  it("maps team/specialty/owner columns and lifecycle statuses onto the seam task", async () => {
    const { layer } = layerFor("lawn-team", {
      rows: [
        taskRow({
          status: "done",
          team: "lawn",
          specialty_tags: ["irrigation", "hedges"],
          owner_id: LAWN,
        }),
      ],
    });
    const listed = await layer.tasks.listRecentTasks(1);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks[0]).toMatchObject({
      status: "done",
      team: "lawn",
      specialtyTags: ["irrigation", "hedges"],
      ownerId: LAWN,
    });
  });
});

/**
 * Adversarial checks (F-021, gv-tester 2026-12-01): failure mappings and
 * refusal orderings the main lifecycle block left implicit, mirroring the
 * stub's adversarial block so both adapters keep refusing identically.
 */
describe("supabase task lifecycle adversarial checks (F-021, gv-tester)", () => {
  const TASK_ID = "22222222-2222-2222-2222-222222222222";
  const GARDENER = "gardener@groundwork.test";

  function layerFor(
    role: string,
    taskOptions: MockTaskOptions = {},
    email = GARDENER,
  ) {
    const mock = mockClient({
      getSession: {
        data: {
          session: {
            user: {
              email,
              user_metadata: { display_name: "Staff", role },
            },
          },
        },
        error: null,
      },
      tasks: taskOptions,
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    return { layer, mock };
  }

  it("refuses PM completion of a new task before any write (transition rules precede permissions)", async () => {
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow()],
    }, "pm@groundwork.test");
    const result = await layer.tasks.completeTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Claim or assign the task before completing it",
    });
    expect(mock.eventInsert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("refuses releasing a done task before any write (done branch)", async () => {
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow({ status: "done", owner_id: GARDENER })],
    }, "pm@groundwork.test");
    const result = await layer.tasks.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Only a claimed or assigned task can be released",
    });
    expect(mock.eventInsert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("maps a completion-photo upload failure to unavailable before any event or status write", async () => {
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow({ status: "assigned", owner_id: GARDENER })],
      upload: { data: null, error: { message: "bucket down" } },
    });
    const result = await layer.tasks.completeTask(TASK_ID, {
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "after.jpg", mime: "image/jpeg" },
      ],
    });
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the photo: bucket down",
    });
    expect(mock.eventInsert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("clears the team with team: null alone: the tagged event records team null and the update writes null (D3)", async () => {
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow({ id: TASK_ID, team: "gardening", specialty_tags: ["roses"] })],
    }, "pm@groundwork.test");
    const result = await layer.tasks.updateTaskTags(TASK_ID, { team: null });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.task.team).toBeUndefined();
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "tagged",
        actor_id: "pm@groundwork.test",
        payload: { team: null, specialtyTags: ["roses"] },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({
      team: null,
      specialty_tags: ["roses"],
    });
    expect(mock.updateQuery.eq).toHaveBeenCalledWith("village_key", "default");
  });

  it("returns an empty history for an M2-era task with no event rows", async () => {
    const { layer } = layerFor("gardening-team", {
      rows: [taskRow()],
      eventsRows: [],
    });
    const listed = await layer.tasks.listTaskEvents(TASK_ID);
    expect(listed).toEqual({ ok: true, events: [] });
  });

  it("stores a mixed-case assignee as the canonical lowercase identity (F-025 mixed-assignee normalization)", async () => {
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow({ id: TASK_ID, status: "new", owner_id: null })],
    }, "pm@groundwork.test");
    // A mixed-case naming of a real staff member converges to the canonical
    // lowercase account email on the seam (createAccount lowercases; the
    // assignee picker passes canonical emails).
    const assigned = await layer.tasks.assignTask(
      TASK_ID,
      "Gardener@Groundwork.Test",
    );
    expect(assigned).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: "gardener@groundwork.test" },
    });
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "assigned",
        actor_id: "pm@groundwork.test",
        payload: { ownerId: "gardener@groundwork.test" },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({
      status: "assigned",
      owner_id: "gardener@groundwork.test",
    });

    // The assignee's own session email is the canonical identity, so their
    // owner checks now pass (the gap the former pin recorded is closed).
    const ownerLayer = layerFor("gardening-team", {
      rows: [
        taskRow({ status: "assigned", owner_id: "gardener@groundwork.test" }),
      ],
    }, "gardener@groundwork.test");
    await expect(
      ownerLayer.layer.tasks.completeTask(TASK_ID),
    ).resolves.toMatchObject({ ok: true, task: { status: "done" } });
  });

  it("stores a claim issued from a mixed-case session identity with the canonical form (F-025)", async () => {
    // The session email reaches the adapter verbatim from auth; the claim
    // write path stores it canonical (trim + lowercase), matching the
    // canonical account email in the task row and the event payload.
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow({ id: TASK_ID, status: "new", owner_id: null })],
    }, "Gardener@Groundwork.Test");
    const claimed = await layer.tasks.claimTask(TASK_ID);
    expect(claimed).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: "gardener@groundwork.test" },
    });
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "claimed",
        actor_id: "gardener@groundwork.test",
        payload: { ownerId: "gardener@groundwork.test" },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({
      status: "assigned",
      owner_id: "gardener@groundwork.test",
    });
  });
});

/**
 * F-025 gv-tester adversarial additions: the regression probe for the
 * comparison side of the seam, plus the trim+lowercase boundary on the
 * assignee input (the blank-assignee refusal is covered in the F-021 block).
 */
describe("supabase identity normalization adversarial checks (F-025, gv-tester)", () => {
  const TASK_ID = "33333333-3333-3333-3333-333333333333";
  const GARDENER = "gardener@groundwork.test";

  function layerFor(
    role: string,
    taskOptions: MockTaskOptions = {},
    email = GARDENER,
  ) {
    const mock = mockClient({
      getSession: {
        data: {
          session: {
            user: {
              email,
              user_metadata: { display_name: "Staff", role },
            },
          },
        },
        error: null,
      },
      tasks: taskOptions,
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    return { layer, mock };
  }

  it("authorizes a mixed-case session for its own canonically-stored task and records the actor canonically (F-025 regression probe)", async () => {
    // F-025 stores claim/assign owners canonical, while mapSession passes the
    // auth email verbatim — so the owner checks must compare canonical forms
    // on both sides, or the very session that claimed the task is refused on
    // complete/release (the harm class the F-024 pin documented — "own owner
    // checks fail" — resurrected through the comparison side). On
    // devteam/main this caller could complete its own claim; F-025 must not
    // regress that. The completed/released events must also record the actor
    // canonically, per deliverable 1 (every write path storing identities).
    const { layer, mock } = layerFor("gardening-team", {
      rows: [taskRow({ id: TASK_ID, status: "assigned", owner_id: GARDENER })],
    }, "Gardener@Groundwork.Test");
    const completed = await layer.tasks.completeTask(TASK_ID);
    expect(completed).toMatchObject({ ok: true, task: { status: "done" } });
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "completed",
        actor_id: GARDENER,
      }),
    );
    const release = layerFor("gardening-team", {
      rows: [taskRow({ id: TASK_ID, status: "assigned", owner_id: GARDENER })],
    }, "Gardener@Groundwork.Test");
    await expect(
      release.layer.tasks.releaseTask(TASK_ID),
    ).resolves.toMatchObject({ ok: true, task: { status: "new" } });
    expect(release.mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "released",
        actor_id: GARDENER,
      }),
    );
  });

  it("stores a whitespace-and-mixed-case assignee as the canonical identity (F-025 boundary)", async () => {
    // trim and lowercase must compose: the pre-F-025 code trimmed only, so
    // this exact input used to land with the mixed-case owner_id verbatim.
    const { layer, mock } = layerFor("property-manager", {
      rows: [taskRow({ id: TASK_ID, status: "new", owner_id: null })],
    }, "pm@groundwork.test");
    const assigned = await layer.tasks.assignTask(
      TASK_ID,
      "  Gardener@Groundwork.Test  ",
    );
    expect(assigned).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: GARDENER },
    });
    expect(mock.update).toHaveBeenCalledWith({
      status: "assigned",
      owner_id: GARDENER,
    });
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "assigned",
        actor_id: "pm@groundwork.test",
        payload: { ownerId: GARDENER },
      }),
    );
  });

  it("stores created_by and the created-event actor canonically for a mixed-case session (F-025 rework)", async () => {
    // Deliverable 1 covers every write path storing identities, not just
    // claim/assign: capture (createTask) also records created_by/actor_id,
    // and mapSession passes the auth email verbatim into the adapter.
    const { layer, mock } = layerFor(
      "gardening-team",
      {},
      "Gardener@Groundwork.Test",
    );
    const created = await layer.tasks.createTask(TASK_INPUT);
    expect(created).toMatchObject({ ok: true, task: { createdBy: GARDENER } });
    expect(mock.insert).toHaveBeenCalledWith(
      expect.objectContaining({ created_by: GARDENER }),
    );
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "created",
        actor_id: GARDENER,
      }),
    );
  });
});

describe("supabase task zone correction (F-048, gv-tester)", () => {
  const TASK_ID = "11111111-1111-1111-1111-111111111111";
  const GARDENER = "gardener@groundwork.test";

  function sessionFor(role: string, email = GARDENER): SupabaseAuthSession {
    return {
      user: {
        email,
        user_metadata: { display_name: "Staff", role },
      },
    };
  }

  function zoneLayerFor(
    role: string,
    taskOptions: MockTaskOptions = {},
    email = GARDENER,
  ) {
    const mock = mockClient({
      getSession: { data: { session: sessionFor(role, email) }, error: null },
      tasks: taskOptions,
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    return { layer, mock };
  }

  it("the PM corrects online: zoned event first, then the zone_id row update", async () => {
    const { layer, mock } = zoneLayerFor(
      "property-manager",
      { rows: [taskRow({ zone_id: "zone-old" })] },
      "pm@groundwork.test",
    );
    const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, zoneId: "zone-new" },
    });
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        task_id: TASK_ID,
        type: "zoned",
        actor_id: "pm@groundwork.test",
        payload: { zoneId: "zone-new" },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({ zone_id: "zone-new" });
    expect(mock.updateQuery.eq).toHaveBeenCalledWith("id", TASK_ID);
    expect(mock.updateQuery.eq).toHaveBeenCalledWith("village_key", "default");
    // Event-first (§7.4, the F-021 pattern): the event lands before the row.
    expect(mock.eventInsert.mock.invocationCallOrder[0]).toBeLessThan(
      mock.update.mock.invocationCallOrder[0],
    );
  });

  it("clearing the zone sends zone_id null in both the event payload and the row update", async () => {
    const { layer, mock } = zoneLayerFor("property-manager", {
      rows: [taskRow({ zone_id: "zone-old" })],
    });
    const result = await layer.tasks.updateTaskZone(TASK_ID, null);
    expect(result).toMatchObject({ ok: true, task: { id: TASK_ID } });
    if (!result.ok) throw new Error("updateTaskZone refused a valid clear");
    // Absent or undefined — either way no zone reference remains.
    expect(result.task.zoneId).toBeUndefined();
    expect(mock.eventInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "zoned",
        payload: { zoneId: null },
      }),
    );
    expect(mock.update).toHaveBeenCalledWith({ zone_id: null });
  });

  it("refuses non-PM roles before any call (gardening and lawn)", async () => {
    for (const role of ["gardening-team", "lawn-team"]) {
      const { layer, mock } = zoneLayerFor(role, { rows: [taskRow()] });
      const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
      expect(result).toMatchObject({
        ok: false,
        reason: "unauthorized",
        message: "Only the property manager can change a task's zone",
      });
      expect(mock.from).not.toHaveBeenCalled();
      expect(mock.eventInsert).not.toHaveBeenCalled();
      expect(mock.update).not.toHaveBeenCalled();
    }
  });

  it("refuses invalid zone input before any call (whitespace; over the id cap)", async () => {
    for (const badZoneId of ["   ", "z".repeat(201)]) {
      const { layer, mock } = zoneLayerFor("property-manager", {
        rows: [taskRow()],
      });
      const result = await layer.tasks.updateTaskZone(TASK_ID, badZoneId);
      expect(result).toMatchObject({
        ok: false,
        reason: "invalid-input",
        message: "Choose a valid zone",
      });
      expect(mock.from).not.toHaveBeenCalled();
      expect(mock.eventInsert).not.toHaveBeenCalled();
      expect(mock.update).not.toHaveBeenCalled();
    }
  });

  it("refuses a signed-out caller before any network call", async () => {
    const mock = mockClient({ getSession: { data: { session: null }, error: null } });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
    expect(result).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("refuses an unknown task with not-found before any write", async () => {
    const { layer, mock } = zoneLayerFor("property-manager", { rows: [] });
    const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
    expect(result).toMatchObject({ ok: false, reason: "not-found" });
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.eventInsert).not.toHaveBeenCalled();
  });

  it("an event-insert failure queues a failed record (retry flush) and returns unavailable", async () => {
    const { layer, mock } = zoneLayerFor("property-manager", {
      rows: [taskRow({ zone_id: "zone-old" })],
      eventInsertError: { message: "events rls denied" },
    });
    const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task event: events rls denied",
    });
    // The failed record waits for the retry flush (§7.9, F-033).
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ state: "failed", attempts: 1 });
    expect(mock.update).not.toHaveBeenCalled();
  });

  it("a row-update failure after the landed event also queues failed (repairable)", async () => {
    const { layer } = zoneLayerFor("property-manager", {
      rows: [taskRow({ zone_id: "zone-old" })],
      updateError: { message: "row boom" },
    });
    const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not update the task: row boom",
    });
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ state: "failed", attempts: 1 });
  });

  it("offline: the zone correction applies locally and queues a lifecycle-event record; the network is never touched", async () => {
    const connectivity = createManualConnectivity(true);
    const mock = mockClient({
      getSession: {
        data: { session: sessionFor("property-manager", "pm@groundwork.test") },
        error: null,
      },
      tasks: { rows: [taskRow({ zone_id: "zone-old" })] },
    });
    const layer = createSupabaseData(CONFIG, {
      createClient: mock.createClient,
      connectivity,
      offlineStore: createInMemoryOfflineStore(),
    });
    // Hydrate: the online read feeds the local model (the hydration
    // precedent in offline-outbox.test.ts) — an offline transition applies
    // against the local read model.
    const listed = await layer.tasks.listRecentTasks(10);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid read");
    const callsBefore = mock.from.mock.calls.length;
    connectivity.setOnline(false);
    const result = await layer.tasks.updateTaskZone(TASK_ID, "zone-new");
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, zoneId: "zone-new", status: "new" },
    });
    // No network traffic left the device after the connectivity cut.
    expect(mock.from.mock.calls.length).toBe(callsBefore);
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ kind: "lifecycle-event", state: "pending" });
    if (!("event" in records[0].payload)) {
      throw new Error("expected a lifecycle-event payload");
    }
    expect(records[0].payload.event).toMatchObject({
      type: "zoned",
      payload: { zoneId: "zone-new" },
    });
    expect(records[0].payload.taskAfter).toMatchObject({ zoneId: "zone-new" });
  });
});

