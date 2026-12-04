import { describe, expect, it, vi } from "vitest";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
} from "./offline";
import { createLocalModel } from "./supabase-local-model";
import { createSupabaseTaskTransitions } from "./supabase-task-transitions";
import type {
  SupabaseDataClient,
  SupabaseTaskEventsInsert,
  SupabaseTaskRow,
  SupabaseTasksSelectQuery,
  SupabaseTasksUpdateQuery,
} from "./supabase";
import { TASK_LIFECYCLE_MESSAGES, TASK_OWNER_PERMISSION_MESSAGES } from "./task-validation";
import type {
  GroundworkCompleteTaskInput,
  GroundworkLifecycleEventOutboxPayload,
  GroundworkRole,
  GroundworkTaskTagUpdate,
  GroundworkUser,
} from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";

// F-061 (PROP-35): the transition guards' failure paths — invalid-transition
// refusals, the owner-or-PM permission walls, and the queued-failure
// ("unavailable") records the online write pair leaves behind. The offline
// branch is pinned per the F-045 PM ratifications: offline transitions
// apply locally and queue (§7.9); the network is never attempted. Fixtures
// mirror supabase-tasks.test.ts's mock client (AC 4: shapes verified against
// the adapter's real client usage — readTaskRow/insertTaskEvent/updateTaskRow
// in supabase-task-rows.ts, the photo upload in completeTask).

const TASK_ID = "11111111-1111-1111-1111-111111111111";
const GARDENER = "gardener@groundwork.test";
const PM = "pm@groundwork.test";

function staff(
  role: GroundworkRole = "gardening-team",
  email = GARDENER,
): GroundworkUser {
  return { email, displayName: "Staff", role, enabled: true };
}

function row(overrides: Partial<SupabaseTaskRow> = {}): SupabaseTaskRow {
  return {
    id: TASK_ID,
    village_key: DEFAULT_VILLAGE_KEY,
    description: "Trim the hedge by villa 4",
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
    created_by: GARDENER,
    created_at: "2026-11-30T09:00:00.000Z",
    ...overrides,
  };
}

/** Per-test behavior for the three client writes the transitions perform. */
interface TransitionClientOptions {
  /** The row readTaskRow returns (absent = empty result). */
  row?: SupabaseTaskRow;
  readError?: { message: string };
  updateError?: { message: string };
  eventInsertError?: { message: string };
}

/** Minimal mock client covering exactly what the transitions touch (AC 4):
 * the tasks select/update pair, the task_events insert, and the storage
 * upload the online completion path performs. */
function transitionClient(options: TransitionClientOptions = {}) {
  const readResult = {
    data: options.row === undefined ? null : [options.row],
    error: options.readError ?? null,
  };
  const selectQuery: SupabaseTasksSelectQuery = {
    eq: vi.fn(() => selectQuery),
    order: vi.fn(() => selectQuery),
    limit: vi.fn(() => selectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(readResult).then(onFulfilled, onRejected),
  };
  const updateResult = { error: options.updateError ?? null };
  const updateQuery: SupabaseTasksUpdateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(updateResult).then(onFulfilled, onRejected),
  };
  const eventInsert = vi.fn<
    (row: SupabaseTaskEventsInsert) => Promise<{
      error: { message: string } | null;
    }>
  >(() => Promise.resolve({ error: options.eventInsertError ?? null }));
  const from = vi.fn((table: string) =>
    table === "task_events"
      ? { insert: eventInsert }
      : { select: () => selectQuery, update: () => updateQuery },
  );
  return {
    client: {
      from: from as unknown as SupabaseDataClient["from"],
    } as unknown as SupabaseDataClient,
    eventInsert,
    selectQuery,
    updateQuery,
  };
}

function harness(options: {
  user?: GroundworkUser | null;
  online?: boolean;
  client?: TransitionClientOptions;
} = {}) {
  const store = createInMemoryOfflineStore();
  const outbox = createOutboxQueue(store);
  const localModel = createLocalModel(store, outbox);
  const connectivity = createManualConnectivity(options.online ?? true);
  const mock = transitionClient(options.client);
  const currentUser = vi.fn(async () =>
    options.user === undefined ? staff() : options.user,
  );
  const transitions = createSupabaseTaskTransitions({
    client: mock.client,
    connectivity,
    outbox,
    currentUser,
    localModel,
  });
  return { transitions, mock, localModel, outbox };
}

/** Puts one row into the local read model so offline transitions find it. */
async function hydrateTask(
  h: ReturnType<typeof harness>,
  overrides: Partial<SupabaseTaskRow> = {},
): Promise<void> {
  await h.localModel.hydrateTasks([row(overrides)]);
}

describe("supabase task transitions — offline refusal branches (F-061, PROP-35)", () => {
  it("refuses an unknown task id with not-found, offline", async () => {
    const h = harness({ online: false });
    const result = await h.transitions.claimTask("no-such-task");
    expect(result).toMatchObject({
      ok: false,
      reason: "not-found",
      message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
    });
  });

  it("refuses an offline claim on a claimed task (invalid transition)", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: PM });
    const result = await h.transitions.claimTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "This task is already claimed or assigned",
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("refuses an offline assign without an assignee", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h);
    const result = await h.transitions.assignTask(TASK_ID, "");
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: TASK_LIFECYCLE_MESSAGES.assignNeedsPerson,
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("refuses an offline assign on a done task", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h, { status: "done" });
    const result = await h.transitions.assignTask(TASK_ID, PM);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "A done task cannot be assigned",
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("applies a valid offline assign locally and queues it without touching the network", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h);
    const result = await h.transitions.assignTask(
      TASK_ID,
      `  Gina@Groundwork.test `,
    );
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "assigned", ownerId: "gina@groundwork.test" },
    });
    expect(h.mock.eventInsert).not.toHaveBeenCalled();
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "lifecycle-event",
      state: "pending",
    });
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.type).toBe("assigned");
    expect(payload.event.payload).toEqual({
      ownerId: "gina@groundwork.test",
    });
  });

  it("refuses an offline release of a task that is not claimed", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "new" });
    const result = await h.transitions.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Only a claimed or assigned task can be released",
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("refuses an offline release by staff who are not the owner", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: PM });
    const result = await h.transitions.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: TASK_OWNER_PERMISSION_MESSAGES.release,
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("releases an unowned assigned task offline with an empty previous owner", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h, { status: "assigned", owner_id: null });
    const result = await h.transitions.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "new", ownerId: undefined },
    });
    const records = await h.outbox.list();
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.payload.previousOwnerId).toBe("");
  });

  it("refuses an offline completion of a task that is not claimed", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "done" });
    const result = await h.transitions.completeTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "This task is already done",
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("refuses an offline completion by staff who are not the owner", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: PM });
    const result = await h.transitions.completeTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: TASK_OWNER_PERMISSION_MESSAGES.complete,
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("refuses an offline completion whose note breaks the length cap", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: GARDENER });
    const result = await h.transitions.completeTask(TASK_ID, {
      note: "x".repeat(2001),
    } as GroundworkCompleteTaskInput);
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Keep the note within 2000 characters",
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("refuses an offline tag update that changes nothing", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h);
    const result = await h.transitions.updateTaskTags(TASK_ID, {});
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: TASK_LIFECYCLE_MESSAGES.tagsNothingToUpdate,
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("clears the team offline when the update's team is null", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h, { team: "lawn", specialty_tags: ["hardening"] });
    const result = await h.transitions.updateTaskTags(TASK_ID, {
      team: null,
    } as GroundworkTaskTagUpdate);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, team: undefined },
    });
    const records = await h.outbox.list();
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.payload).toEqual({
      team: null,
      specialtyTags: ["hardening"],
    });
  });

  it("clears empty specialty tags offline", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h, { team: null, specialty_tags: ["hardening"] });
    const result = await h.transitions.updateTaskTags(TASK_ID, {
      specialtyTags: [],
    } as GroundworkTaskTagUpdate);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, specialtyTags: undefined },
    });
    const records = await h.outbox.list();
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.payload).toEqual({ team: null, specialtyTags: [] });
  });

  it("refuses an offline zone update with a blank reference", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h);
    const result = await h.transitions.updateTaskZone(TASK_ID, "   ");
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: TASK_LIFECYCLE_MESSAGES.zoneInvalid,
    });
    expect(await h.outbox.list()).toHaveLength(0);
  });

  it("clears the zone offline when the reference is null (F-048)", async () => {
    const h = harness({ online: false, user: staff("property-manager") });
    await hydrateTask(h, { zone_id: "zone-1" });
    const result = await h.transitions.updateTaskZone(TASK_ID, null);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, zoneId: undefined },
    });
    const records = await h.outbox.list();
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.payload).toEqual({ zoneId: null });
  });
});

describe("supabase task transitions — online failure paths (F-061, PROP-35)", () => {
  it("refuses a non-string assignee before any network write", async () => {
    const h = harness({ user: staff("property-manager") });
    const result = await h.transitions.assignTask(
      TASK_ID,
      42 as unknown as string,
    );
    expect(result).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: TASK_LIFECYCLE_MESSAGES.assignNeedsPerson,
    });
    expect(h.mock.eventInsert).not.toHaveBeenCalled();
  });

  it("queues a failed record when the assign event insert is refused (RLS)", async () => {
    const h = harness({
      user: staff("property-manager"),
      client: { row: row(), eventInsertError: { message: "events rls denied" } },
    });
    const result = await h.transitions.assignTask(TASK_ID, PM);
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task event: events rls denied",
    });
    // Event-first ordering (§7.5): no row update after a refused event.
    expect(h.mock.eventInsert).toHaveBeenCalledTimes(1);
    expect(h.mock.updateQuery.eq).not.toHaveBeenCalled();
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "lifecycle-event",
      state: "failed",
      lastError: "Could not save the task event: events rls denied",
    });
  });

  it("queues a failed record when the assign row update is refused (RLS)", async () => {
    const h = harness({
      user: staff("property-manager"),
      client: { row: row(), updateError: { message: "tasks rls denied" } },
    });
    const result = await h.transitions.assignTask(TASK_ID, PM);
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not update the task: tasks rls denied",
    });
    expect(h.mock.eventInsert).toHaveBeenCalledTimes(1);
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "lifecycle-event",
      state: "failed",
      lastError: "Could not update the task: tasks rls denied",
    });
  });

  it("queues a failed record when the release event insert is refused (RLS)", async () => {
    const h = harness({
      user: staff("property-manager"),
      client: {
        row: row({ status: "assigned", owner_id: null }),
        eventInsertError: { message: "events rls denied" },
      },
    });
    const result = await h.transitions.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task event: events rls denied",
    });
    // An unowned assigned task releases with an empty previous owner (F-025).
    const inserted = h.mock.eventInsert.mock.calls[0]?.[0];
    expect(inserted?.payload).toEqual({ previousOwnerId: "" });
  });

  it("queues a failed record when the release row update is refused (RLS)", async () => {
    const h = harness({
      user: staff("property-manager"),
      client: {
        row: row({ status: "assigned", owner_id: null }),
        updateError: { message: "tasks rls denied" },
      },
    });
    const result = await h.transitions.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not update the task: tasks rls denied",
    });
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ kind: "lifecycle-event", state: "failed" });
  });

  it("falls back to the row's team (or null) when the tag update omits it", async () => {
    const h = harness({
      user: staff("property-manager"),
      client: { row: row({ team: "weeding", specialty_tags: null }) },
    });
    const result = await h.transitions.updateTaskTags(TASK_ID, {
      specialtyTags: ["irrigation"],
    } as GroundworkTaskTagUpdate);
    expect(result).toMatchObject({ ok: true, task: { id: TASK_ID } });
    if (!result.ok) throw new Error("updateTaskTags refused a valid update");
    // "weeding" is not one of §7.3's teams → the fallback leaves the tag off.
    expect("team" in result.task).toBe(false);
    expect(result.task.specialtyTags).toEqual(["irrigation"]);
    // "weeding" is not one of §7.3's teams → the fallback writes null.
    const inserted = h.mock.eventInsert.mock.calls[0]?.[0];
    expect(inserted?.payload).toEqual({
      team: null,
      specialtyTags: ["irrigation"],
    });
  });

  it("falls back to the row's tags (empty when null) when the tag update omits them", async () => {
    const h = harness({
      user: staff("property-manager"),
      client: { row: row({ team: null, specialty_tags: null }) },
    });
    const result = await h.transitions.updateTaskTags(TASK_ID, {
      team: "lawn",
    } as GroundworkTaskTagUpdate);
    expect(result).toMatchObject({ ok: true, task: { id: TASK_ID } });
    const inserted = h.mock.eventInsert.mock.calls[0]?.[0];
    expect(inserted?.payload).toEqual({ team: "lawn", specialtyTags: [] });
  });
});

// gv-tester adversarial pins (F-061): the offline SUCCESS paths the refusal
// tests above leave unpinned. Offline claim/release/complete are the field
// workflow (§7.9, F-033): they apply locally and queue pending, and the
// network is never attempted — a regression that "optimizes" an offline
// transition into a network write must fail here. The completion pins also
// pin the blobRef contract the F-035 flush replays from.
describe("supabase task transitions — offline success paths (gv-tester pins, F-061)", () => {
  it("applies an offline claim locally and queues pending; the network is never attempted", async () => {
    const h = harness({ online: false });
    await hydrateTask(h);
    const result = await h.transitions.claimTask(TASK_ID);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "assigned", ownerId: GARDENER },
    });
    expect(h.mock.eventInsert).not.toHaveBeenCalled();
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "lifecycle-event",
      state: "pending",
    });
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.type).toBe("claimed");
    expect(payload.event.payload).toEqual({ ownerId: GARDENER });
  });

  it("an offline release by the task's owner skips the permission wall and queues pending", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: GARDENER });
    const result = await h.transitions.releaseTask(TASK_ID);
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "new" },
    });
    if (!result.ok) throw new Error("release refused its own owner");
    expect(result.task.ownerId).toBeUndefined();
    expect(h.mock.eventInsert).not.toHaveBeenCalled();
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "lifecycle-event",
      state: "pending",
    });
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.payload.previousOwnerId).toBe(GARDENER);
  });

  it("an offline completion with a photo stores the bytes and queues blobRefs; the network is never attempted", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: GARDENER });
    const result = await h.transitions.completeTask(TASK_ID, {
      photos: [
        {
          bytes: new Uint8Array([1, 2, 3]),
          filename: "done.jpg",
          mime: "image/jpeg",
        },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "done" },
    });
    expect(h.mock.eventInsert).not.toHaveBeenCalled();
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      kind: "lifecycle-event",
      state: "pending",
    });
    const record = records[0];
    const blobRefs = record.blobRefs ?? [];
    expect(blobRefs).toHaveLength(1);
    expect(blobRefs[0]).toMatchObject({
      filename: "done.jpg",
      mime: "image/jpeg",
      size: 3,
    });
    expect(blobRefs[0].ref.length).toBeGreaterThan(0);
    const payload = record.payload as GroundworkLifecycleEventOutboxPayload;
    // Offline, the payload's photoRefs point at the durable blob refs —
    // replay (F-035) uploads the bytes and substitutes the real paths.
    expect(payload.event.payload.photoRefs).toEqual([blobRefs[0].ref]);
  });

  it("an offline photo-less completion queues a record with no blobRefs key (boundary)", async () => {
    const h = harness({ online: false });
    await hydrateTask(h, { status: "assigned", owner_id: GARDENER });
    const result = await h.transitions.completeTask(TASK_ID, { note: "pruned" });
    expect(result).toMatchObject({
      ok: true,
      task: { id: TASK_ID, status: "done" },
    });
    const records = await h.outbox.list();
    expect(records).toHaveLength(1);
    expect("blobRefs" in records[0]).toBe(false);
    const payload = records[0].payload as GroundworkLifecycleEventOutboxPayload;
    expect(payload.event.payload.photoRefs).toEqual([]);
  });
});
