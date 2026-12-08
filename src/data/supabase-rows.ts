import {
  DEFAULT_VILLAGE_KEY,
  GROUNDWORK_TASK_EVENT_TYPES,
  GROUNDWORK_TASK_STATUSES,
  GROUNDWORK_TASK_TEAMS,
} from "./types";
import type {
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskEventType,
  GroundworkTaskLocation,
  GroundworkTaskResident,
} from "./types";
import { TASK_LOCATION_SOURCES, taskTransitionRefusal } from "./task-validation";
import type {
  SupabaseTaskEventRow,
  SupabaseTaskRow,
  SupabaseTasksInsert,
  SupabaseTasksUpdate,
} from "./supabase-client";

/** The private photo bucket this adapter uploads to (F-007; migration 0001). */
export const TASK_PHOTO_BUCKET = "task-photos";

/**
 * Task ids are generated client-side so photo storage paths can include
 * them before the row is inserted. crypto.randomUUID requires a secure
 * context; the fallback keeps plain-http LAN deployments working.
 */
export function newTaskId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `task-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Event ids are client-generated like task ids (same secure-context
 * fallback; migration 0002 stores them unique per row). */
export function newEventId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `event-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Zone/villa ids are client-generated like task ids (F-045; migration 0004
 * stores them as the zones primary key). */
export function newZoneId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `zone-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Overlay ids are client-generated like task ids (F-047; migration 0005
 * stores them as the map_overlays primary key — and their storage paths
 * include them, the task-id precedent). */
export function newOverlayId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `overlay-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Schedule ids are client-generated like task ids (F-062; migration 0007
 * stores them as the schedules primary key — and generation run ids share
 * the mint, ids are opaque). */
export function newScheduleId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `schedule-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Subscription ids are client-generated like task ids (F-074; migration
 * 0009 stores them as the push_subscriptions primary key). */
export function newSubscriptionId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `sub-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** The private map-overlay bucket this adapter uploads to (F-047; migration
 * 0005). Private because a marked-up village map can name villas — the
 * photo bucket's privacy reasoning. */
export const OVERLAY_BUCKET = "map-overlays";

/** A row's lifecycle status; "new" fallback is unreachable while the
 * migration 0002 check constraint holds (same defensive pattern as
 * locationFromRow). */
export function rowStatus(row: SupabaseTaskRow): "new" | "assigned" | "done" {
  return (
    GROUNDWORK_TASK_STATUSES.find(
      (candidate) => candidate === row.status,
    ) ?? "new"
  );
}

/** Storage path: village/task/photo — village-scoped from the start (§7.15).
 * Shared with the stub's simulated sync backend (F-035: the simulated
 * server stores photos under the same deterministic paths). */
export function taskPhotoPath(
  taskId: string,
  index: number,
  filename: string,
): string {
  return `${DEFAULT_VILLAGE_KEY}/${taskId}/${index + 1}-${safeFilename(filename)}`;
}

/** Completion-evidence storage path (F-021, §7.5), sibling of the capture
 * paths: village/task/done/photo. */
export function completedPhotoPath(
  taskId: string,
  index: number,
  filename: string,
): string {
  return `${DEFAULT_VILLAGE_KEY}/${taskId}/done/${index + 1}-${safeFilename(filename)}`;
}

function safeFilename(filename: string): string {
  const safe = filename.trim().replace(/[^A-Za-z0-9._-]+/g, "-");
  return safe.length > 0 ? safe : "photo";
}

function locationFromRow(row: SupabaseTaskRow): GroundworkTaskLocation {
  const source =
    TASK_LOCATION_SOURCES.find((candidate) => candidate === row.location_source) ??
    "none";
  const location: GroundworkTaskLocation = { source };
  if (row.location_lat !== null) location.lat = row.location_lat;
  if (row.location_lon !== null) location.lon = row.location_lon;
  if (row.location_accuracy_m !== null) location.accuracyM = row.location_accuracy_m;
  if (row.location_note !== null) location.note = row.location_note;
  return location;
}

function residentFromRow(row: SupabaseTaskRow): GroundworkTaskResident | undefined {
  const resident: GroundworkTaskResident = {};
  if (row.resident_unit !== null) resident.unit = row.resident_unit;
  if (row.resident_lumin_ref !== null) resident.luminRef = row.resident_lumin_ref;
  if (row.resident_requester_name !== null) {
    resident.requesterName = row.resident_requester_name;
  }
  return Object.keys(resident).length > 0 ? resident : undefined;
}

/** Maps a tasks-table row to the seam's GroundworkTask. Nullable columns map
 * to absent fields; unknown location sources map to "none" (the schema
 * default) and unknown statuses/teams are unreachable while the migration's
 * check constraints hold. */
export function rowToTask(row: SupabaseTaskRow): GroundworkTask {
  const task: GroundworkTask = {
    id: row.id,
    villageKey: row.village_key,
    description: row.description,
    photoRefs: row.photo_refs ?? [],
    location: locationFromRow(row),
    status:
      GROUNDWORK_TASK_STATUSES.find(
        (candidate) => candidate === row.status,
      ) ?? "new",
    resident: residentFromRow(row),
    createdBy: row.created_by ?? "",
    createdAt: row.created_at ?? "",
  };
  const team = GROUNDWORK_TASK_TEAMS.find(
    (candidate) => candidate === row.team,
  );
  if (team !== undefined) task.team = team;
  const specialtyTags = (row.specialty_tags ?? []).filter(
    (tag) => tag.length > 0,
  );
  if (specialtyTags.length > 0) task.specialtyTags = specialtyTags;
  if (row.owner_id !== null && row.owner_id.length > 0) {
    task.ownerId = row.owner_id;
  }
  // F-048: the zone/villa reference (nullable, FK'd to zones — migration
  // 0006); a stored empty string is treated as absent.
  if (row.zone_id !== null && row.zone_id.length > 0) {
    task.zoneId = row.zone_id;
  }
  // F-062: provenance (generated tasks only) — a stored empty string is
  // treated as absent, the zone_id precedent.
  if (row.schedule_id !== null && row.schedule_id.length > 0) {
    task.scheduleId = row.schedule_id;
  }
  if (row.generation_run_id !== null && row.generation_run_id.length > 0) {
    task.generationRunId = row.generation_run_id;
  }
  if (row.scheduled_for !== null && row.scheduled_for.length > 0) {
    task.scheduledFor = row.scheduled_for;
  }
  return task;
}

/** Maps a task_events row to the seam's GroundworkTaskEvent (F-021). The
 * payload jsonb is written only by this adapter (insert policy requires
 * actor_id = auth.email()), so the cast is trusted; an unknown type is
 * unreachable while the migration's check constraint holds. */
export function rowToEvent(row: SupabaseTaskEventRow): GroundworkTaskEvent {
  const payload: GroundworkTaskEventPayload =
    row.payload === null || typeof row.payload !== "object"
      ? {}
      : { ...row.payload };
  return {
    id: row.id,
    taskId: row.task_id,
    type:
      GROUNDWORK_TASK_EVENT_TYPES.find(
        (candidate) => candidate === row.type,
      ) ?? "created",
    actorId: row.actor_id ?? "",
    at: row.at ?? "",
    payload,
  };
}

/**
 * Maps a seam task (e.g. an outbox payload's queued capture, F-035) back to
 * the tasks-table insert shape. The flush replays the client-minted task row
 * verbatim — the same mapping the online capture path builds inline.
 */
export function taskToInsertRow(task: GroundworkTask): SupabaseTasksInsert {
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
    // F-062: generated-task provenance (null for captured tasks) — the
    // flush replays generated tasks with their provenance verbatim.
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

/**
 * Whether the server's current status forbids a replayed lifecycle event
 * (F-035 deliverable 3) — the same rules the online path enforces, applied
 * against the SERVER's state (§7.9 reconciliation). Null when the
 * transition is legal; the refusal message otherwise.
 */
export function lifecycleRefusal(
  type: GroundworkTaskEventType,
  status: "new" | "assigned" | "done",
): string | null {
  switch (type) {
    case "claimed":
      return status === "new" ? null : taskTransitionRefusal("claim", status);
    case "assigned":
      return status === "done" ? taskTransitionRefusal("assign", "done") : null;
    case "released":
      return status === "assigned" ? null : taskTransitionRefusal("release", status);
    case "completed":
      return status === "assigned" ? null : taskTransitionRefusal("complete", status);
    case "tagged":
    case "zoned":
    case "created":
      return null;
  }
}

/** The task-row changes one replayed lifecycle event applies (F-035) — the
 * same writes the online path performs, derived from the event payload. */
export function rowChangesForEvent(event: GroundworkTaskEvent): SupabaseTasksUpdate {
  const payload = event.payload;
  switch (event.type) {
    case "claimed":
    case "assigned":
      return { status: "assigned", owner_id: payload.ownerId ?? null };
    case "released":
      return { status: "new", owner_id: null };
    case "completed":
      return { status: "done" };
    case "tagged":
      return {
        team: payload.team ?? null,
        specialty_tags: payload.specialtyTags ?? [],
      };
    case "zoned":
      // F-048: the corrected (or cleared, null) zone reference.
      return { zone_id: payload.zoneId ?? null };
    case "created":
      return {};
  }
}

/**
 * Builds one lifecycle event with a client-minted id (F-033: minted once
 * at transition time so every outbox record is self-contained and a
 * failed attempt's replay reuses the same id — §7.9).
 */
export function buildLifecycleEvent(input: {
  taskId: string;
  type: GroundworkTaskEventType;
  actorId: string;
  payload: GroundworkTaskEventPayload;
}): GroundworkTaskEvent {
  return {
    id: newEventId(),
    taskId: input.taskId,
    type: input.type,
    actorId: input.actorId,
    at: new Date().toISOString(),
    payload: input.payload,
  };
}
