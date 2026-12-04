import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_VILLAGE_KEY, GROUNDWORK_TASK_TEAMS } from "./types";
import type {
  GroundworkTask,
  GroundworkTaskEventPayload,
  GroundworkTaskEventType,
  GroundworkTaskStatus,
} from "./types";
import type {
  SupabaseTaskEventRow,
  SupabaseTaskRow,
} from "./supabase-client";
import {
  OVERLAY_BUCKET,
  TASK_PHOTO_BUCKET,
  buildLifecycleEvent,
  completedPhotoPath,
  lifecycleRefusal,
  newEventId,
  newOverlayId,
  newTaskId,
  newZoneId,
  rowChangesForEvent,
  rowStatus,
  rowToEvent,
  rowToTask,
  taskPhotoPath,
  taskToInsertRow,
} from "./supabase-rows";

// F-061 (PROP-35): the mapping half of the supabase-rows shard. The mapped
// failure paths live here — the degenerate/null row shapes and unknown enum
// values the migration check constraints make unreachable but the adapter
// still defends against — asserted against the seam's own GroundworkTask /
// GroundworkTaskEvent shapes.

/** A tasks-table row as migration 0002 stores it (fixture shape shared with
 * supabase-tasks.test.ts's taskRow helper). */
function row(overrides: Partial<SupabaseTaskRow> = {}): SupabaseTaskRow {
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
function eventRow(
  overrides: Partial<SupabaseTaskEventRow> = {},
): SupabaseTaskEventRow {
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

/** The fully-populated GroundworkTask the default row maps to. */
function populatedTask(): GroundworkTask {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    villageKey: DEFAULT_VILLAGE_KEY,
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
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("supabase-rows client-generated ids", () => {
  it("mints ids from crypto.randomUUID when available", () => {
    const uuid = vi.fn(() => "minted-uuid");
    vi.stubGlobal("crypto", { randomUUID: uuid });
    expect(newTaskId()).toBe("minted-uuid");
    expect(newEventId()).toBe("minted-uuid");
    expect(newZoneId()).toBe("minted-uuid");
    expect(newOverlayId()).toBe("minted-uuid");
    expect(uuid).toHaveBeenCalledTimes(4);
  });

  it("falls back to prefixed timestamp ids when crypto is absent", () => {
    vi.stubGlobal("crypto", undefined);
    expect(newTaskId()).toMatch(/^task-[a-z0-9]+-[a-z0-9]+$/);
    expect(newEventId()).toMatch(/^event-[a-z0-9]+-[a-z0-9]+$/);
    expect(newZoneId()).toMatch(/^zone-[a-z0-9]+-[a-z0-9]+$/);
    expect(newOverlayId()).toMatch(/^overlay-[a-z0-9]+-[a-z0-9]+$/);
  });

  it("falls back when crypto exists without randomUUID", () => {
    vi.stubGlobal("crypto", {});
    expect(newTaskId()).toMatch(/^task-[a-z0-9]+-[a-z0-9]+$/);
  });
});

describe("supabase-rows storage paths", () => {
  it("exposes the private buckets (F-007/F-047)", () => {
    expect(TASK_PHOTO_BUCKET).toBe("task-photos");
    expect(OVERLAY_BUCKET).toBe("map-overlays");
  });

  it("builds village-scoped capture paths from the 1-based photo index", () => {
    expect(taskPhotoPath("task-1", 0, "hedge.jpg")).toBe(
      `${DEFAULT_VILLAGE_KEY}/task-1/1-hedge.jpg`,
    );
    expect(completedPhotoPath("task-1", 0, "after.jpg")).toBe(
      `${DEFAULT_VILLAGE_KEY}/task-1/done/1-after.jpg`,
    );
  });

  it("sanitizes unsafe filename characters into dashes", () => {
    expect(taskPhotoPath("task-1", 0, "my photo #1!.jpg")).toBe(
      `${DEFAULT_VILLAGE_KEY}/task-1/1-my-photo-1-.jpg`,
    );
  });

  it("collapses unsafe filename runs into single dashes", () => {
    expect(taskPhotoPath("task-1", 1, "###")).toBe(
      `${DEFAULT_VILLAGE_KEY}/task-1/2--`,
    );
  });

  it("falls back to 'photo' when the filename sanitizes to empty", () => {
    expect(completedPhotoPath("task-1", 0, "  ")).toBe(
      `${DEFAULT_VILLAGE_KEY}/task-1/done/1-photo`,
    );
  });
});

describe("supabase-rows rowStatus", () => {
  it("returns the row's known lifecycle status", () => {
    expect(rowStatus(row({ status: "assigned" }))).toBe("assigned");
    expect(rowStatus(row({ status: "done" }))).toBe("done");
  });

  it("defaults an unknown status to new (same defensive pattern as the mapping)", () => {
    expect(rowStatus(row({ status: "archived" }))).toBe("new");
    expect(rowStatus(row({ status: null }))).toBe("new");
  });
});

describe("supabase-rows rowToTask", () => {
  it("maps a fully-populated row to the seam task", () => {
    expect(rowToTask(row())).toEqual(populatedTask());
  });

  it("maps null and degenerate row fields to absent task fields", () => {
    const task = rowToTask(
      row({
        photo_refs: null,
        location_source: "telepathy",
        location_lat: null,
        location_lon: null,
        location_accuracy_m: null,
        location_note: null,
        status: null,
        resident_unit: null,
        resident_lumin_ref: null,
        resident_requester_name: null,
        owner_id: null,
        zone_id: null,
    schedule_id: null,
    generation_run_id: null,
    scheduled_for: null,
        specialty_tags: null,
        team: "weeding",
        created_by: null,
        created_at: null,
      }),
    );
    expect(task.photoRefs).toEqual([]);
    expect(task.location).toEqual({ source: "none" });
    expect(task.status).toBe("new");
    expect(task.resident).toBeUndefined();
    expect(task.ownerId).toBeUndefined();
    expect(task.zoneId).toBeUndefined();
    expect(task.specialtyTags).toBeUndefined();
    expect(task.team).toBeUndefined();
    expect(task.createdBy).toBe("");
    expect(task.createdAt).toBe("");
  });

  it("maps every resident field the row carries", () => {
    expect(
      rowToTask(
        row({
          resident_unit: "Villa 4",
          resident_lumin_ref: "LUM-123",
          resident_requester_name: "Ada",
        }),
      ).resident,
    ).toEqual({ unit: "Villa 4", luminRef: "LUM-123", requesterName: "Ada" });
  });

  it("keeps empty strings and empty tag lists from becoming fields", () => {
    const task = rowToTask(
      row({
        specialty_tags: ["", "hardening"],
        owner_id: "",
        zone_id: "",
        team: "lawn",
      }),
    );
    expect(task.specialtyTags).toEqual(["hardening"]);
    expect(task.ownerId).toBeUndefined();
    expect(task.zoneId).toBeUndefined();
    expect(task.team).toBe("lawn");
    expect(GROUNDWORK_TASK_TEAMS).toContain("lawn");
  });
});

describe("supabase-rows rowToEvent", () => {
  it("maps a known event row, copying the payload", () => {
    const rowEvent = eventRow();
    const event = rowToEvent(rowEvent);
    expect(event).toEqual({
      id: rowEvent.id,
      taskId: rowEvent.task_id,
      type: "created",
      actorId: "gardener@groundwork.test",
      at: "2026-11-30T09:00:00.000Z",
      payload: { description: "Trim the hedge by villa 4" },
    });
    event.payload.note = "mutated";
    expect(rowEvent.payload).toEqual({
      description: "Trim the hedge by villa 4",
    });
  });

  it("maps null/degenerate event fields to the seam's defaults", () => {
    const event = rowToEvent(
      eventRow({
        type: "vanished",
        actor_id: null,
        at: null,
        payload: null,
      }),
    );
    expect(event.type).toBe("created");
    expect(event.actorId).toBe("");
    expect(event.at).toBe("");
    expect(event.payload).toEqual({});
  });

  it("treats a non-object payload as empty", () => {
    const event = rowToEvent(
      eventRow({ payload: 42 as unknown as SupabaseTaskEventRow["payload"] }),
    );
    expect(event.payload).toEqual({});
  });
});

describe("supabase-rows taskToInsertRow", () => {
  it("replays a fully-populated task as the insert shape", () => {
    expect(
      taskToInsertRow({
        ...populatedTask(),
        status: "assigned",
        team: "gardening",
        specialtyTags: ["hardening"],
        ownerId: "gardener@groundwork.test",
        zoneId: "zone-1",
        // F-062: generated-task provenance maps to its columns.
        scheduleId: "sched-1",
        generationRunId: "run-1",
        scheduledFor: "2026-03-02",
        resident: {
          unit: "Villa 4",
          luminRef: "LUM-123",
          requesterName: "Ada",
        },
      }),
    ).toEqual({
      id: "11111111-1111-1111-1111-111111111111",
      village_key: DEFAULT_VILLAGE_KEY,
      description: "Trim the hedge by villa 4",
      photo_refs: ["default/11111111-1111-1111-1111-111111111111/1-hedge.jpg"],
      location_source: "gps",
      location_lat: 51.4,
      location_lon: -0.1,
      location_accuracy_m: 5,
      location_note: "by the gate",
      status: "assigned",
      team: "gardening",
      specialty_tags: ["hardening"],
      owner_id: "gardener@groundwork.test",
      zone_id: "zone-1",
      schedule_id: "sched-1",
      generation_run_id: "run-1",
      scheduled_for: "2026-03-02",
      resident_unit: "Villa 4",
      resident_lumin_ref: "LUM-123",
      resident_requester_name: "Ada",
      created_by: "gardener@groundwork.test",
      created_at: "2026-11-30T09:00:00.000Z",
    });
  });

  it("maps absent optional fields to null columns", () => {
    expect(
      taskToInsertRow({
        ...populatedTask(),
        resident: undefined,
        team: undefined,
        specialtyTags: undefined,
        ownerId: undefined,
        zoneId: undefined,
        location: { source: "none" },
        photoRefs: [],
      }),
    ).toMatchObject({
      photo_refs: [],
      location_source: "none",
      location_lat: null,
      location_lon: null,
      location_accuracy_m: null,
      location_note: null,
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
    });
  });
});

describe("supabase-rows lifecycleRefusal", () => {
  const cases: Array<[GroundworkTaskEventType, GroundworkTaskStatus, string | null]> = [
    ["claimed", "new", null],
    ["claimed", "assigned", "This task is already claimed or assigned"],
    ["claimed", "done", "A done task cannot be claimed"],
    ["assigned", "new", null],
    ["assigned", "assigned", null],
    ["assigned", "done", "A done task cannot be assigned"],
    ["released", "new", "Only a claimed or assigned task can be released"],
    ["released", "assigned", null],
    ["released", "done", "Only a claimed or assigned task can be released"],
    ["completed", "new", "Claim or assign the task before completing it"],
    ["completed", "assigned", null],
    ["completed", "done", "This task is already done"],
    ["tagged", "new", null],
    ["tagged", "done", null],
    ["zoned", "assigned", null],
    ["created", "new", null],
  ];

  for (const [type, status, expected] of cases) {
    it(`lifecycleRefusal(${type}, ${status})`, () => {
      expect(lifecycleRefusal(type, status)).toBe(expected);
    });
  }
});

describe("supabase-rows rowChangesForEvent", () => {
  function event(
    type: GroundworkTaskEventType,
    payload: GroundworkTaskEventPayload = {},
  ): Parameters<typeof rowChangesForEvent>[0] {
    return {
      id: "event-1",
      taskId: "task-1",
      type,
      actorId: "gardener@groundwork.test",
      at: "2026-11-30T09:00:00.000Z",
      payload,
    };
  }

  it("claimed/assigned set status assigned with the payload's owner (or null)", () => {
    expect(
      rowChangesForEvent(event("claimed", { ownerId: "g@groundwork.test" })),
    ).toEqual({ status: "assigned", owner_id: "g@groundwork.test" });
    expect(
      rowChangesForEvent(event("assigned", { ownerId: "pm@groundwork.test" })),
    ).toEqual({ status: "assigned", owner_id: "pm@groundwork.test" });
    expect(rowChangesForEvent(event("claimed"))).toEqual({
      status: "assigned",
      owner_id: null,
    });
  });

  it("released clears the owner", () => {
    expect(
      rowChangesForEvent(event("released", { previousOwnerId: "g@x" })),
    ).toEqual({ status: "new", owner_id: null });
  });

  it("completed marks the task done", () => {
    expect(rowChangesForEvent(event("completed"))).toEqual({ status: "done" });
  });

  it("tagged writes the payload's team and tags (null/empty when absent)", () => {
    expect(
      rowChangesForEvent(
        event("tagged", { team: "lawn", specialtyTags: ["irrigation"] }),
      ),
    ).toEqual({ team: "lawn", specialty_tags: ["irrigation"] });
    expect(rowChangesForEvent(event("tagged"))).toEqual({
      team: null,
      specialty_tags: [],
    });
  });

  it("zoned writes the payload's zone reference (null when absent)", () => {
    expect(rowChangesForEvent(event("zoned", { zoneId: "zone-9" }))).toEqual({
      zone_id: "zone-9",
    });
    expect(rowChangesForEvent(event("zoned"))).toEqual({ zone_id: null });
  });

  it("created changes nothing", () => {
    expect(rowChangesForEvent(event("created"))).toEqual({});
  });
});

describe("supabase-rows buildLifecycleEvent", () => {
  it("builds a self-contained event with a client-minted id (F-033)", () => {
    const built = buildLifecycleEvent({
      taskId: "task-1",
      type: "claimed",
      actorId: "g@groundwork.test",
      payload: { ownerId: "g@groundwork.test" },
    });
    expect(built.id).not.toBe("");
    expect(built.taskId).toBe("task-1");
    expect(built.type).toBe("claimed");
    expect(built.actorId).toBe("g@groundwork.test");
    expect(built.payload).toEqual({ ownerId: "g@groundwork.test" });
    expect(() => new Date(built.at).toISOString()).not.toThrow();
  });
});
