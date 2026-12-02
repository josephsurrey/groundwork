import type {
  GroundworkNewZone,
  GroundworkZoneKind,
  GroundworkZonePoint,
  GroundworkZoneUpdate,
} from "./types";
import { GROUNDWORK_ZONE_KINDS } from "./types";

/** Name bound mirroring the migration 0004 check on zones.name. */
export const ZONE_NAME_MAX_LENGTH = 200;

/** §7.6: a zone polygon is an ordered point list of at least three points. */
export const ZONE_POLYGON_MIN_POINTS = 3;

/** §7.6: a villa is a point of interest — exactly one pin. */
export const ZONE_PIN_POINTS = 1;

/**
 * Validates zone/villa input for createZone (F-045, §7.6): kind and name are
 * required; a zone polygon carries ≥3 ordered points, a villa pin exactly
 * one. Refusal messages are field copy: short, plain, glove-friendly
 * (design doc §11) — the same policy as validateNewTask.
 */
export function validateNewZone(
  input: GroundworkNewZone,
): { ok: true; value: GroundworkNewZone } | { ok: false; message: string } {
  if (!GROUNDWORK_ZONE_KINDS.includes(input.kind)) {
    return { ok: false, message: "Choose whether this is a zone or a villa" };
  }
  const name = input.name?.trim();
  if (name === undefined || name.length === 0) {
    return { ok: false, message: "Enter a zone name" };
  }
  if (name.length > ZONE_NAME_MAX_LENGTH) {
    return {
      ok: false,
      message: `Keep the zone name within ${ZONE_NAME_MAX_LENGTH} characters`,
    };
  }
  const points = validatePoints(input.kind, input.points);
  if (!points.ok) return points;
  return { ok: true, value: { kind: input.kind, name, points: points.value } };
}

/**
 * Validates a zone edit for updateZone (F-045, §7.6 — zones are editable
 * ongoing): every provided field must be valid, and an empty edit is
 * refused. Points are validated against the record's (immutable) kind.
 */
export function validateZoneUpdate(
  update: GroundworkZoneUpdate,
  kind: GroundworkZoneKind,
): { ok: true; value: GroundworkZoneUpdate } | { ok: false; message: string } {
  const name = update.name?.trim();
  if (update.name !== undefined && (name === undefined || name.length === 0)) {
    return { ok: false, message: "Enter a zone name" };
  }
  if (name !== undefined && name.length > ZONE_NAME_MAX_LENGTH) {
    return {
      ok: false,
      message: `Keep the zone name within ${ZONE_NAME_MAX_LENGTH} characters`,
    };
  }
  let points: GroundworkZonePoint[] | undefined;
  if (update.points !== undefined) {
    const validated = validatePoints(kind, update.points);
    if (!validated.ok) return validated;
    points = validated.value;
  }
  if (name === undefined && points === undefined) {
    return { ok: false, message: "Nothing to change" };
  }
  return {
    ok: true,
    value: {
      ...(name === undefined ? {} : { name }),
      ...(points === undefined ? {} : { points }),
    },
  };
}

/**
 * Kind-specific geometry rules (§7.6): a zone needs at least
 * ZONE_POLYGON_MIN_POINTS ordered points, a villa exactly one pin. Every
 * point must carry a finite lat/lon in range.
 */
function validatePoints(
  kind: GroundworkZoneKind,
  points: unknown,
): { ok: true; value: GroundworkZonePoint[] } | { ok: false; message: string } {
  if (!Array.isArray(points)) {
    return { ok: false, message: "Draw the zone on the map (a list of points)" };
  }
  if (kind === "villa" && points.length !== ZONE_PIN_POINTS) {
    return { ok: false, message: `A villa is marked with exactly one pin` };
  }
  if (kind === "zone" && points.length < ZONE_POLYGON_MIN_POINTS) {
    return {
      ok: false,
      message: `A zone needs at least ${ZONE_POLYGON_MIN_POINTS} points`,
    };
  }
  const validated: GroundworkZonePoint[] = [];
  for (const [index, raw] of points.entries()) {
    const candidate = (raw ?? {}) as Partial<GroundworkZonePoint>;
    const lat = candidate.lat;
    if (
      typeof lat !== "number" ||
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90
    ) {
      return {
        ok: false,
        message: `Zone point ${index + 1} needs a valid latitude`,
      };
    }
    const lon = candidate.lon;
    if (
      typeof lon !== "number" ||
      !Number.isFinite(lon) ||
      lon < -180 ||
      lon > 180
    ) {
      return {
        ok: false,
        message: `Zone point ${index + 1} needs a valid longitude`,
      };
    }
    validated.push({ lat, lon });
  }
  return { ok: true, value: validated };
}
