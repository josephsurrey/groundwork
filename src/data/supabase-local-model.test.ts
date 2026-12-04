import { describe, expect, it } from "vitest";
import { createInMemoryOfflineStore, createOutboxQueue } from "./offline";
import { createLocalModel } from "./supabase-local-model";
import type {
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskQueueFilter,
} from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { SupabaseTaskEventRow, SupabaseTaskRow } from "./supabase-client";

// F-061 (PROP-35): the local read model's read-side guards — the queue
// filters, the newest-first tie-break, the event payload copies, and the
// hydration rule that pending/failed outbox records keep their local-first
// task version (F-033). The write-side helpers (applyLocally, blobs, failed
// records) are exercised by the offline/flush suites; the offline
// transitions suite drives this model through the real instances.

const GARDENER = "gardener@groundwork.test";

function task(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-1",
    villageKey: DEFAULT_VILLAGE_KEY,
    description: "Trim the hedge",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: GARDENER,
    createdAt: "2026-11-30T09:00:00.000Z",
    ...overrides,
  };
}

function event(
  taskId: string,
  id = `evt-${taskId}`,
  payload: GroundworkTaskEventPayload = {},
): GroundworkTaskEvent {
  return {
    id,
    taskId,
    type: "created",
    actorId: GARDENER,
    at: "2026-11-30T09:00:00.000Z",
    payload,
  };
}

function row(overrides: Partial<SupabaseTaskRow> = {}): SupabaseTaskRow {
  return {
    id: "task-1",
    village_key: DEFAULT_VILLAGE_KEY,
    description: "Trim the hedge",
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

function eventRow(
  overrides: Partial<SupabaseTaskEventRow> = {},
): SupabaseTaskEventRow {
  return {
    id: "evt-task-1",
    task_id: "task-1",
    village_key: DEFAULT_VILLAGE_KEY,
    type: "created",
    actor_id: GARDENER,
    at: "2026-11-30T09:00:00.000Z",
    payload: {},
    ...overrides,
  };
}

/** Builds a model and seeds it with optimistic applies (each task gets its
 * own created event, so seq order follows the seed order). */
async function seededModel(tasks: GroundworkTask[]) {
  const store = createInMemoryOfflineStore();
  const outbox = createOutboxQueue(store);
  const model = createLocalModel(store, outbox);
  for (const t of tasks) await model.applyLocally(t, event(t.id));
  return { store, outbox, model };
}

describe("supabase-local-model localQueues", () => {
  it("excludes done tasks, orders oldest-first with the seq tie-break, and returns copies", async () => {
    const { model } = await seededModel([
      task({ id: "a", createdAt: "2026-11-30T09:00:00.000Z" }),
      task({ id: "b", status: "assigned", createdAt: "2026-11-30T09:00:00.000Z" }),
      task({ id: "c", status: "assigned", createdAt: "2026-11-30T08:00:00.000Z" }),
      task({ id: "d", status: "done", createdAt: "2026-11-30T10:00:00.000Z" }),
    ]);
    const queued = model.localQueues({} as GroundworkTaskQueueFilter);
    expect(queued.map((t) => t.id)).toEqual(["c", "a", "b"]);
    queued[0].description = "mutated";
    expect(model.findLocalTask("c")?.description).toBe("Trim the hedge");
  });

  it("includeDone: true keeps done tasks in the queue", async () => {
    const { model } = await seededModel([
      task({ id: "a" }),
      task({ id: "d", status: "done" }),
    ]);
    const queued = model.localQueues({
      includeDone: true,
    } as GroundworkTaskQueueFilter);
    expect(queued.map((t) => t.id)).toEqual(["a", "d"]);
  });

  it("filters by team, including the untagged bucket", async () => {
    const { model } = await seededModel([
      task({ id: "g", team: "gardening" }),
      task({ id: "l", team: "lawn" }),
      task({ id: "u" }),
    ]);
    expect(
      model.localQueues({ team: "lawn" } as GroundworkTaskQueueFilter).map((t) => t.id),
    ).toEqual(["l"]);
    expect(
      model.localQueues({ team: "untagged" } as GroundworkTaskQueueFilter).map((t) => t.id),
    ).toEqual(["u"]);
    expect(
      model.localQueues({} as GroundworkTaskQueueFilter).map((t) => t.id),
    ).toEqual(["g", "l", "u"]);
  });

  it("filters by specialty tag; untagged tasks never match", async () => {
    const { model } = await seededModel([
      task({ id: "i", specialtyTags: ["irrigation"] }),
      task({ id: "h", specialtyTags: ["hardening"] }),
      task({ id: "n" }),
    ]);
    expect(
      model
        .localQueues({ specialtyTag: "irrigation" } as GroundworkTaskQueueFilter)
        .map((t) => t.id),
    ).toEqual(["i"]);
  });
});

describe("supabase-local-model localRecentTasks", () => {
  it("orders newest-first and breaks createdAt ties by newest seq", async () => {
    const { model } = await seededModel([
      task({ id: "a", createdAt: "2026-11-30T09:00:00.000Z" }),
      task({ id: "b", createdAt: "2026-11-30T09:00:00.000Z" }),
      task({ id: "c", createdAt: "2026-11-30T10:00:00.000Z" }),
    ]);
    expect(model.localRecentTasks(2).map((t) => t.id)).toEqual(["c", "b"]);
  });

  it("bounds the list to the requested size", async () => {
    const { model } = await seededModel([task({ id: "a" }), task({ id: "b" })]);
    expect(model.localRecentTasks(1).map((t) => t.id)).toEqual(["b"]);
  });
});

describe("supabase-local-model localEventsFor", () => {
  it("lists one task's events in seq order and copies array payloads", async () => {
    const { model } = await seededModel([
      task({ id: "task-1" }),
      task({ id: "task-2" }),
    ]);
    await model.applyLocally(
      task({ id: "task-1" }),
      event("task-1", "evt-2", {
        photoRefs: ["p1"],
        specialtyTags: ["irrigation"],
      }),
    );
    const events = model.localEventsFor("task-1");
    expect(events.map((e) => e.id)).toEqual(["evt-task-1", "evt-2"]);
    events[1].payload.photoRefs?.push("mutated");
    events[1].payload.specialtyTags?.push("mutated");
    const again = model.localEventsFor("task-1");
    expect(again[1].payload.photoRefs).toEqual(["p1"]);
    expect(again[1].payload.specialtyTags).toEqual(["irrigation"]);
    expect(model.localEventsFor("task-2").map((e) => e.id)).toEqual([
      "evt-task-2",
    ]);
  });
});

describe("supabase-local-model findLocalTask", () => {
  it("matches on the trimmed id and misses otherwise", async () => {
    const { model } = await seededModel([task({ id: "task-1" })]);
    expect(model.findLocalTask("  task-1 ")?.id).toBe("task-1");
    expect(model.findLocalTask("task-2")).toBeUndefined();
  });
});

describe("supabase-local-model hydrateTasks", () => {
  it("never overwrites a task version an outbox record references (local-first)", async () => {
    const { model, outbox } = await seededModel([
      task({ id: "task-1", description: "local edit" }),
    ]);
    await outbox.enqueue({
      kind: "create-task",
      payload: {
        task: task({ id: "task-1", description: "local edit" }),
        createdEvent: event("task-1"),
      },
    });
    await model.hydrateTasks([
      row({ id: "task-1", description: "server version" }),
      row({ id: "task-2", description: "fresh from the server" }),
    ]);
    expect(model.findLocalTask("task-1")?.description).toBe("local edit");
    expect(model.findLocalTask("task-2")?.description).toBe(
      "fresh from the server",
    );
  });
});

describe("supabase-local-model hydrateEvents", () => {
  it("appends mapped event rows to the read model", async () => {
    const { model } = await seededModel([task({ id: "task-1" })]);
    await model.hydrateEvents([
      eventRow(),
      eventRow({ id: "evt-2", type: "claimed", payload: { ownerId: GARDENER } }),
    ]);
    const events = model.localEventsFor("task-1");
    expect(events.map((e) => e.type)).toEqual(["created", "claimed"]);
  });
});
