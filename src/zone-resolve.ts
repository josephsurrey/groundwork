/**
 * Pure zone-resolution geometry (F-048, §7.6): tapping the capture screen's
 * map or a GPS fix resolves to an active zone — a containing polygon wins,
 * else the nearest polygon, else a villa pin within the stated threshold.
 * Pure functions over plain lat/lon data: no seam access, no browser APIs,
 * no Leaflet — the unit tests pin every branch (fixture zones) and the
 * capture screen drives the resolution through them.
 *
 * Distances use the haversine formula over the sphere (village scale: the
 * planar simplification is unnecessary and the formula is short); polygon
 * distance walks the edges with planar point-to-segment math projected onto
 * local metres, which at village scale is exact enough to order zones.
 */

import type { GroundworkZone, GroundworkZonePoint } from "./data/types";

/** EARTH_RADIUS_M: the mean Earth radius for haversine (metres). */
const EARTH_RADIUS_M = 6_371_000;

/**
 * The stated villa-pin threshold (F-048 deliverable 3): a tap counts as
 * selecting a villa when it lands within this distance of the pin — glove
 * and GPS accuracy friendly, recorded in the F-048 build report.
 */
export const VILLA_PIN_THRESHOLD_M = 25;

const DEG_TO_RAD = Math.PI / 180;

/** Great-circle distance between two points, in metres (haversine). */
export function distanceMeters(a: GroundworkZonePoint, b: GroundworkZonePoint): number {
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = (b.lon - a.lon) * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Planar distance from a point to a segment's line between two vertices, in
 * metres, projected onto a local equirectangular frame (village scale — a
 * few hundred metres — where the projection error is negligible). Used only
 * to ORDER polygons by closeness, never for the villa threshold.
 */
function distanceToSegmentM(
  point: GroundworkZonePoint,
  a: GroundworkZonePoint,
  b: GroundworkZonePoint,
): number {
  const latRad = point.lat * DEG_TO_RAD;
  const px = point.lon * Math.cos(latRad);
  const ax = a.lon * Math.cos(latRad);
  const bx = b.lon * Math.cos(latRad);
  const py = point.lat;
  const ay = a.lat;
  const by = b.lat;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return distanceMeters(point, a);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));
  return distanceMeters(point, {
    lat: ay + t * dy,
    lon: (ax + t * dx) / Math.cos(latRad),
  });
}

/** Distance from a point to a polygon's nearest edge (metres). */
function distanceToPolygonM(
  point: GroundworkZonePoint,
  points: GroundworkZonePoint[],
): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    nearest = Math.min(nearest, distanceToSegmentM(point, a, b));
  }
  return nearest;
}

/**
 * Point-in-polygon (F-048): the standard even-odd ray-cast rule over the
 * vertex list. A polygon needs ≥3 points (zone-validation); a shorter list
 * can never contain the point.
 */
export function pointInPolygon(
  point: GroundworkZonePoint,
  points: readonly GroundworkZonePoint[],
): boolean {
  if (points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    const crossesLat =
      a.lat > point.lat !== b.lat > point.lat;
    if (crossesLat) {
      const intersectionLon =
        ((b.lon - a.lon) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lon;
      if (point.lon < intersectionLon) inside = !inside;
    }
  }
  return inside;
}

function activePolygonCandidates(
  zones: readonly GroundworkZone[],
): GroundworkZone[] {
  // Retired zones are excluded everywhere (§7.17: out of active lists).
  return zones.filter((zone) => !zone.retired);
}

/**
 * Map-tap resolve (F-048 deliverable 3): the containing polygon wins; a tap
 * within VILLA_PIN_THRESHOLD_M of a villa pin selects that villa (the
 * nearest pin when several qualify); otherwise null (no match — the unit
 * test pins it). Ties break by the provided list's order (name-ordered).
 */
export function resolveZoneAtPoint(
  point: GroundworkZonePoint,
  zones: readonly GroundworkZone[],
): GroundworkZone | null {
  const candidates = activePolygonCandidates(zones);
  for (const zone of candidates) {
    if (zone.kind === "zone" && pointInPolygon(point, zone.points)) {
      return zone;
    }
  }
  let nearestPin: { zone: GroundworkZone; distance: number } | null = null;
  for (const zone of candidates) {
    if (zone.kind !== "villa" || zone.points.length !== 1) continue;
    const distance = distanceMeters(point, zone.points[0]);
    if (distance <= VILLA_PIN_THRESHOLD_M) {
      if (nearestPin === null || distance < nearestPin.distance) {
        nearestPin = { zone, distance };
      }
    }
  }
  return nearestPin === null ? null : nearestPin.zone;
}

/**
 * GPS nearest-zone resolve (F-048 deliverable 4): the containing polygon
 * wins (a fix inside a zone IS in that zone — §7.6 "nearest zone
 * auto-suggested"); else the nearest polygon by edge distance; else the
 * nearest villa pin within VILLA_PIN_THRESHOLD_M (a distant villa must not
 * drag a suggestion). Null when nothing qualifies (suggest, never force).
 */
export function resolveNearestZone(
  point: GroundworkZonePoint,
  zones: readonly GroundworkZone[],
): GroundworkZone | null {
  const candidates = activePolygonCandidates(zones);
  for (const zone of candidates) {
    if (zone.kind === "zone" && pointInPolygon(point, zone.points)) {
      return zone;
    }
  }
  let nearest: { zone: GroundworkZone; distance: number; pin: boolean } | null =
    null;
  for (const zone of candidates) {
    if (zone.kind === "villa") {
      if (zone.points.length !== 1) continue;
      const distance = distanceMeters(point, zone.points[0]);
      if (distance > VILLA_PIN_THRESHOLD_M) continue;
      if (nearest === null || distance < nearest.distance) {
        nearest = { zone, distance, pin: true };
      }
      continue;
    }
    const distance = distanceToPolygonM(point, zone.points);
    if (nearest === null || (nearest.pin === false && distance < nearest.distance)) {
      nearest = { zone, distance, pin: false };
    }
  }
  return nearest === null ? null : nearest.zone;
}
