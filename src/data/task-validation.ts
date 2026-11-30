import type {
  GroundworkNewTask,
  GroundworkNewTaskPhoto,
  GroundworkTaskLocation,
  GroundworkTaskLocationSource,
  GroundworkTaskResident,
} from "./types";

/**
 * Seam-level task validation (F-007): both adapters refuse the same input
 * with the same messages, so capture-form feedback (F-008/F-009) never
 * depends on which provider is live. Photo compression (F-009) must respect
 * the same allowlist and count cap.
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

export const TASK_LOCATION_SOURCES: readonly GroundworkTaskLocationSource[] = [
  "gps",
  "manual",
  "none",
];

/**
 * The normalized input both adapters persist: description trimmed, photos
 * defaulted to [], location defaulted to { source: "none" } (so F-008's
 * text-only path can omit it), resident fields trimmed with empty ones
 * dropped.
 */
export interface ValidatedNewTask {
  description: string;
  photos: GroundworkNewTaskPhoto[];
  location: GroundworkTaskLocation;
  resident?: GroundworkTaskResident;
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
  const photos = input.photos ?? [];
  if (!Array.isArray(photos)) {
    return { ok: false, message: "Photos must be a list of files" };
  }
  if (photos.length > TASK_PHOTO_MAX_COUNT) {
    return { ok: false, message: `Attach at most ${TASK_PHOTO_MAX_COUNT} photos` };
  }
  for (const photo of photos) {
    if (!(photo.bytes instanceof Uint8Array) || photo.bytes.length === 0) {
      return { ok: false, message: "A photo could not be read" };
    }
    if (!TASK_PHOTO_MIME_ALLOWLIST.includes(photo.mime)) {
      return { ok: false, message: "Photos must be JPEG, PNG, or WebP" };
    }
    if (
      typeof photo.filename !== "string" ||
      photo.filename.trim().length === 0
    ) {
      return { ok: false, message: "A photo is missing its filename" };
    }
  }
  const locationRefusalMessage = locationRefusal(input.location);
  if (locationRefusalMessage !== null) {
    return { ok: false, message: locationRefusalMessage };
  }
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
      photos: photos.map((photo) => ({
        bytes: photo.bytes,
        filename: photo.filename.trim(),
        mime: photo.mime,
      })),
      location: normalizeLocation(input.location),
      resident: normalizeResident(resident),
    },
  };
}
