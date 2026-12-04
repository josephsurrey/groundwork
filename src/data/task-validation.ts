import type {
  GroundworkCompleteTaskInput,
  GroundworkNewTask,
  GroundworkNewTaskPhoto,
  GroundworkTaskLocation,
  GroundworkTaskLocationSource,
  GroundworkTaskResident,
  GroundworkTaskTagUpdate,
  GroundworkTaskTeam,
} from "./types";
import { GROUNDWORK_TASK_TEAMS } from "./types";

/**
 * Seam-level task validation (F-007): both adapters refuse the same input
 * with the same messages, so capture-form feedback (F-008/F-009) never
 * depends on which provider is live. Photo compression (F-009) must respect
 * the same allowlist and count cap. F-021 adds completion (§7.5) and tag
 * (D3) validation plus the shared lifecycle refusal copy.
 */
export const TASK_PHOTO_MIME_ALLOWLIST: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];
export const TASK_PHOTO_MAX_COUNT = 2;
export const TASK_DESCRIPTION_MAX_LENGTH = 2000;
export const TASK_LOCATION_NOTE_MAX_LENGTH = 500;
export const TASK_RESIDENT_FIELD_MAX_LENGTH = 200;
/** Seam sanity caps for specialty tags (§7.3); the spec sets no numbers, so
 * these are the smallest limits that keep a correction useful without
 * unbounded input (recorded in the F-021 build report). */
export const TASK_SPECIALTY_TAG_MAX_COUNT = 10;
export const TASK_SPECIALTY_TAG_MAX_LENGTH = 50;

/**
 * Transition and permission refusals (F-021), shared by both adapters so
 * board feedback (F-022/F-023) never depends on which provider is live.
 */
export const TASK_LIFECYCLE_MESSAGES = {
  taskNotFound: "No task found for this id",
  assignPermission: "Only the property manager can assign tasks",
  assignNeedsPerson: "Choose a staff member to assign",
  tagsPermission: "Only the property manager can change task tags",
  tagsNothingToUpdate: "Choose a team or specialty tags to update",
  zonePermission: "Only the property manager can change a task's zone",
  zoneInvalid: "Choose a valid zone",
} as const;

/** One refusal per illegal transition, keyed by (method, from-status). */
export function taskTransitionRefusal(
  method: "claim" | "assign" | "release" | "complete",
  status: "new" | "assigned" | "done",
): string {
  if (method === "claim") {
    return status === "done"
      ? "A done task cannot be claimed"
      : "This task is already claimed or assigned";
  }
  if (method === "assign") {
    return "A done task cannot be assigned";
  }
  if (method === "release") {
    return "Only a claimed or assigned task can be released";
  }
  return status === "done"
    ? "This task is already done"
    : "Claim or assign the task before completing it";
}

/** Owner-or-PM permission refusals (D2/D3), shared by both adapters. */
export const TASK_OWNER_PERMISSION_MESSAGES = {
  release: "Only the task's owner or the property manager can release it",
  complete: "Only the task's owner or the property manager can mark it done",
} as const;

export const TASK_LOCATION_SOURCES: readonly GroundworkTaskLocationSource[] = [
  "gps",
  "manual",
  "none",
];

/**
 * Seam sanity cap for a zone reference id (F-048): zone ids are uuids
 * client-side, so 200 characters (the zone-name bound's size) is generous;
 * the cap keeps a malformed input from persisting unbounded text.
 */
export const TASK_ZONE_ID_MAX_LENGTH = 200;

/**
 * Validates a task's zone reference (F-048): shape only — the seam cannot
 * verify existence client-side (the assignTask precedent); the Supabase
 * adapter's migration 0006 foreign key enforces it server-side. `null`
 * clears the reference (updateTaskZone); a capture simply omits zoneId.
 */
export function validateTaskZoneId(
  zoneId: string | null,
): { ok: true; value: string | undefined } | { ok: false; message: string } {
  if (zoneId === null) return { ok: true, value: undefined };
  if (typeof zoneId !== "string") {
    return { ok: false, message: TASK_LIFECYCLE_MESSAGES.zoneInvalid };
  }
  const trimmed = zoneId.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: TASK_LIFECYCLE_MESSAGES.zoneInvalid };
  }
  if (trimmed.length > TASK_ZONE_ID_MAX_LENGTH) {
    return { ok: false, message: TASK_LIFECYCLE_MESSAGES.zoneInvalid };
  }
  return { ok: true, value: trimmed };
}

/**
 * The normalized input both adapters persist: description trimmed, photos
 * defaulted to [], location defaulted to { source: "none" } (so F-008's
 * text-only path can omit it), resident fields trimmed with empty ones
 * dropped, and the optional zone reference trimmed with empty dropped
 * (F-048).
 */
export interface ValidatedNewTask {
  description: string;
  photos: GroundworkNewTaskPhoto[];
  location: GroundworkTaskLocation;
  resident?: GroundworkTaskResident;
  zoneId?: string;
  /** F-062 (generated tasks only): routing tags + provenance, passed
   * through as given by the schedules slice (their only writer). */
  team?: GroundworkTaskTeam;
  specialtyTags?: string[];
  scheduleId?: string;
  generationRunId?: string;
  scheduledFor?: string;
}

export type ValidatedNewTaskResult =
  | { ok: true; value: ValidatedNewTask }
  | { ok: false; message: string };

function locationRefusal(
  location: GroundworkTaskLocation | undefined,
): string | null {
  if (location === undefined) return null;
  if (!TASK_LOCATION_SOURCES.includes(location.source)) {
    return "Choose a valid location source";
  }
  for (const key of ["lat", "lon", "accuracyM"] as const) {
    const value = location[key];
    if (value !== undefined && !Number.isFinite(value)) {
      return "Enter a valid location";
    }
  }
  // F-010: coordinate bounds, inclusive at the poles/antimeridian. The UI's
  // GPS fixes and typed notes are the only writers in M2, but the seam holds
  // the rule so both adapters refuse the same input with the same copy.
  if (
    (location.lat !== undefined && (location.lat < -90 || location.lat > 90)) ||
    (location.lon !== undefined &&
      (location.lon < -180 || location.lon > 180))
  ) {
    return "Enter a valid location";
  }
  if (
    location.note !== undefined &&
    location.note.trim().length > TASK_LOCATION_NOTE_MAX_LENGTH
  ) {
    return `Keep the location note within ${TASK_LOCATION_NOTE_MAX_LENGTH} characters`;
  }
  return null;
}

function normalizeLocation(
  location: GroundworkTaskLocation | undefined,
): GroundworkTaskLocation {
  if (location === undefined) return { source: "none" };
  const normalized: GroundworkTaskLocation = { source: location.source };
  if (location.lat !== undefined) normalized.lat = location.lat;
  if (location.lon !== undefined) normalized.lon = location.lon;
  if (location.accuracyM !== undefined) normalized.accuracyM = location.accuracyM;
  const note = location.note?.trim();
  if (note !== undefined && note.length > 0) normalized.note = note;
  return normalized;
}

/**
 * F-025 (F-024 PM mandate): the canonical stored form of an identity input
 * (email) on the data seam — trim, then lowercase. Null/empty passes through
 * unchanged per the current validation policy (callers keep their emptiness
 * rules); every stored identity converges to the canonical account email.
 */
export function normalizeIdentity(value: string): string {
  return value.trim().toLowerCase();
}

function trimOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

function normalizeResident(
  resident: GroundworkTaskResident | undefined,
): GroundworkTaskResident | undefined {
  if (resident === undefined) return undefined;
  const normalized: GroundworkTaskResident = {};
  const unit = trimOrUndefined(resident.unit);
  if (unit !== undefined) normalized.unit = unit;
  const luminRef = trimOrUndefined(resident.luminRef);
  if (luminRef !== undefined) normalized.luminRef = luminRef;
  const requesterName = trimOrUndefined(resident.requesterName);
  if (requesterName !== undefined) normalized.requesterName = requesterName;
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * Validates and normalizes photo input, shared by createTask (F-007) and
 * completeTask (F-021, §7.5 — completion photos obey the same rules).
 * Refusal messages are capture-form copy: short, plain, glove-friendly
 * (design doc §11).
 */
export function validateTaskPhotos(
  photos: unknown,
): { ok: true; value: GroundworkNewTaskPhoto[] } | { ok: false; message: string } {
  if (!Array.isArray(photos)) {
    return { ok: false, message: "Photos must be a list of files" };
  }
  if (photos.length > TASK_PHOTO_MAX_COUNT) {
    return { ok: false, message: `Attach at most ${TASK_PHOTO_MAX_COUNT} photos` };
  }
  const validated: GroundworkNewTaskPhoto[] = [];
  for (const photo of photos) {
    const candidate = (photo ?? {}) as Partial<GroundworkNewTaskPhoto>;
    const bytes = candidate.bytes;
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      return { ok: false, message: "A photo could not be read" };
    }
    const mime = candidate.mime;
    if (typeof mime !== "string" || !TASK_PHOTO_MIME_ALLOWLIST.includes(mime)) {
      return { ok: false, message: "Photos must be JPEG, PNG, or WebP" };
    }
    const filename = candidate.filename;
    if (typeof filename !== "string" || filename.trim().length === 0) {
      return { ok: false, message: "A photo is missing its filename" };
    }
    validated.push({ bytes, filename: filename.trim(), mime });
  }
  return { ok: true, value: validated };
}

/**
 * Validates and normalizes createTask input. Refusal messages are
 * capture-form copy: short, plain, glove-friendly (design doc §11).
 */
export function validateNewTask(
  input: GroundworkNewTask,
): ValidatedNewTaskResult {
  if (input === null || typeof input !== "object") {
    return { ok: false, message: "Describe the task" };
  }
  const description =
    typeof input.description === "string" ? input.description.trim() : "";
  if (description.length === 0) {
    return { ok: false, message: "Describe the task" };
  }
  if (description.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return {
      ok: false,
      message: `Describe the task in ${TASK_DESCRIPTION_MAX_LENGTH} characters or fewer`,
    };
  }
  const photosResult = validateTaskPhotos(input.photos ?? []);
  if (!photosResult.ok) {
    return photosResult;
  }
  const locationRefusalMessage = locationRefusal(input.location);
  if (locationRefusalMessage !== null) {
    return { ok: false, message: locationRefusalMessage };
  }
  let zoneId: string | undefined;
  if (input.zoneId !== undefined) {
    const zone = validateTaskZoneId(input.zoneId);
    if (!zone.ok) return { ok: false, message: zone.message };
    zoneId = zone.value;
  }
  // F-062 (generated tasks only): the schedules slice is the only writer —
  // trimmed passthrough, empties dropped, tags shape-checked. Captures
  // leave every field absent.
  const team =
    input.team !== undefined &&
    GROUNDWORK_TASK_TEAMS.includes(input.team)
      ? input.team
      : undefined;
  const specialtyTags = (input.specialtyTags ?? [])
    .map((tag) => trimOrUndefined(tag))
    .filter((tag): tag is string => tag !== undefined);
  const provenance = {
    scheduleId: trimOrUndefined(input.scheduleId),
    generationRunId: trimOrUndefined(input.generationRunId),
    scheduledFor: trimOrUndefined(input.scheduledFor),
  };
  const resident = input.resident;
  if (resident !== undefined) {
    for (const [key, label] of [
      ["unit", "unit"],
      ["luminRef", "Lumin ref"],
      ["requesterName", "requester name"],
    ] as const) {
      const value = resident[key];
      if (
        value !== undefined &&
        value.trim().length > TASK_RESIDENT_FIELD_MAX_LENGTH
      ) {
        return {
          ok: false,
          message: `Keep the resident ${label} within ${TASK_RESIDENT_FIELD_MAX_LENGTH} characters`,
        };
      }
    }
  }
  return {
    ok: true,
    value: {
      description,
      photos: photosResult.value,
      location: normalizeLocation(input.location),
      resident: normalizeResident(resident),
      ...(zoneId === undefined ? {} : { zoneId }),
      ...(team === undefined ? {} : { team }),
      ...(specialtyTags.length > 0 ? { specialtyTags } : {}),
      ...(provenance.scheduleId === undefined ? {} : { scheduleId: provenance.scheduleId }),
      ...(provenance.generationRunId === undefined
        ? {}
        : { generationRunId: provenance.generationRunId }),
      ...(provenance.scheduledFor === undefined
        ? {}
        : { scheduledFor: provenance.scheduledFor }),
    },
  };
}

/** The normalized completeTask input (F-021): note trimmed with empties
 * dropped, photos validated exactly as at capture (§7.5). */
export interface ValidatedCompleteTask {
  note?: string;
  photos: GroundworkNewTaskPhoto[];
}

export type ValidatedCompleteTaskResult =
  | { ok: true; value: ValidatedCompleteTask }
  | { ok: false; message: string };

export function validateCompleteTask(
  input: GroundworkCompleteTaskInput,
): ValidatedCompleteTaskResult {
  if (input === null || typeof input !== "object") {
    return { ok: false, message: "Add a completion note or photo" };
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > TASK_DESCRIPTION_MAX_LENGTH) {
    return {
      ok: false,
      message: `Keep the note within ${TASK_DESCRIPTION_MAX_LENGTH} characters`,
    };
  }
  const photosResult = validateTaskPhotos(input.photos ?? []);
  if (!photosResult.ok) {
    return photosResult;
  }
  return {
    ok: true,
    value: {
      note: note.length > 0 ? note : undefined,
      photos: photosResult.value,
    },
  };
}

/** The normalized updateTaskTags input (F-021, D3): only provided fields, so
 * the adapters append exactly one tagged event per correction. */
export interface ValidatedTaskTags {
  team?: GroundworkTaskTeam | null;
  specialtyTags?: string[];
}

export type ValidatedTaskTagsResult =
  | { ok: true; value: ValidatedTaskTags }
  | { ok: false; message: string };

export function validateTaskTags(
  update: GroundworkTaskTagUpdate,
): ValidatedTaskTagsResult {
  if (update === null || typeof update !== "object") {
    return { ok: false, message: TASK_LIFECYCLE_MESSAGES.tagsNothingToUpdate };
  }
  if (update.team !== undefined && update.team !== null) {
    if (!GROUNDWORK_TASK_TEAMS.includes(update.team)) {
      return { ok: false, message: "Choose a valid team" };
    }
  }
  const teamProvided = update.team !== undefined;
  let specialtyTags: string[] | undefined;
  if (update.specialtyTags !== undefined) {
    if (!Array.isArray(update.specialtyTags)) {
      return { ok: false, message: "Specialty tags must be a list" };
    }
    if (update.specialtyTags.length > TASK_SPECIALTY_TAG_MAX_COUNT) {
      return {
        ok: false,
        message: `Use at most ${TASK_SPECIALTY_TAG_MAX_COUNT} specialty tags`,
      };
    }
    const trimmed: string[] = [];
    for (const tag of update.specialtyTags) {
      const value = typeof tag === "string" ? tag.trim() : "";
      if (value.length === 0) {
        return { ok: false, message: "Specialty tags cannot be empty" };
      }
      if (value.length > TASK_SPECIALTY_TAG_MAX_LENGTH) {
        return {
          ok: false,
          message: `Keep specialty tags within ${TASK_SPECIALTY_TAG_MAX_LENGTH} characters`,
        };
      }
      trimmed.push(value);
    }
    specialtyTags = trimmed;
  }
  if (!teamProvided && specialtyTags === undefined) {
    return { ok: false, message: TASK_LIFECYCLE_MESSAGES.tagsNothingToUpdate };
  }
  return {
    ok: true,
    value: {
      ...(teamProvided ? { team: update.team } : {}),
      ...(specialtyTags !== undefined ? { specialtyTags } : {}),
    },
  };
}
