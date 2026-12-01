/**
 * Human one-line summaries for captured tasks (F-011): shared by the
 * capture confirmation and the recent-captures list so both screens
 * describe the same persisted task in the same words. Pure functions —
 * no seam access, no browser APIs beyond Date parsing.
 */
import type {
  GroundworkTaskEvent,
  GroundworkTaskLocation,
  GroundworkTaskTeam,
} from "./data/types";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Location summary (F-011): the note when there is one, "GPS" for a fix
 * without a note, "No location" otherwise (the seam's source "none").
 * A GPS fix plus a typed note shows the note — the words a colleague can
 * act on beat coordinates on a phone screen.
 */
export function formatLocationSummary(
  location: GroundworkTaskLocation,
): string {
  const note = location.note?.trim();
  if (note !== undefined && note.length > 0) return note;
  if (location.source === "gps") return "GPS";
  return "No location";
}

/**
 * Created date as "30 Nov 2026, 14:05" in the device's local time, built
 * without locale APIs so the format is identical on every phone (§11:
 * plain, dense, readable outdoors).
 */
export function formatTaskDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * Short created date as "30 Nov 2026" (F-022 board rows: the task's age at a
 * glance, no time-of-day clutter on a dense board row). Same no-locale-APIs
 * rule as formatTaskDate so every phone renders identically (§11).
 */
export function formatTaskShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/**
 * Coordinates as plain text for the detail view (F-023), following the
 * F-010 readout pattern ("51.5074, -0.1278 ±12 m"): never a map. Null when
 * the task carries no fix; the accuracy segment is dropped when unknown.
 */
export function formatCoordinates(
  location: GroundworkTaskLocation,
): string | null {
  if (location.lat === undefined || location.lon === undefined) return null;
  const base = `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`;
  return location.accuracyM === undefined
    ? base
    : `${base} ±${Math.round(location.accuracyM)} m`;
}

/** How a name resolver maps an identity-key id (email) to display text. */
export type TaskEventNameResolver = (id: string) => string;

const formatTeam = (team: GroundworkTaskTeam | null): string =>
  team ?? "untagged";

const formatTagList = (tags: readonly string[]): string =>
  tags.length === 0 ? "none" : tags.join(", ");

/**
 * One-line payload summaries for the history/evidence list (F-023, §7.4),
 * oldest → newest alongside the events. Pure: no seam, no browser APIs.
 *
 * Each event type summarizes only its documented payload keys (F-021):
 * created → description; claimed → owner; assigned → assignee; released →
 * previous owner; completed → note and photo count; tagged → the tag change
 * old → new, where the old value is the accumulated state of every earlier
 * event in the walk (a task starts untagged — §7.3 D4). An event whose
 * payload adds nothing visible (a claimed event without an owner, a no-op
 * tag record) summarizes as null; the type/actor/timestamp line still shows.
 */
export function taskEventSummaries(
  events: readonly GroundworkTaskEvent[],
  resolveName: TaskEventNameResolver,
): Array<string | null> {
  let team: GroundworkTaskTeam | null = null;
  let specialty: string[] = [];
  return events.map((event) => {
    const payload = event.payload;
    switch (event.type) {
      case "created":
        return payload.description ?? null;
      case "claimed":
        return payload.ownerId === undefined
          ? null
          : `Owner: ${resolveName(payload.ownerId)}`;
      case "assigned":
        return payload.ownerId === undefined
          ? null
          : `Assigned to ${resolveName(payload.ownerId)}`;
      case "released":
        return payload.previousOwnerId
          ? `Previous owner: ${resolveName(payload.previousOwnerId)}`
          : null;
      case "completed": {
        const parts: string[] = [];
        if (payload.note !== undefined) parts.push(`Note: ${payload.note}`);
        const photoCount = payload.photoRefs?.length ?? 0;
        if (photoCount > 0) {
          parts.push(
            `${photoCount} completion ${photoCount === 1 ? "photo" : "photos"}`,
          );
        }
        return parts.length === 0 ? null : parts.join(" — ");
      }
      case "tagged": {
        const nextTeam = payload.team === undefined ? team : payload.team;
        const nextSpecialty =
          payload.specialtyTags === undefined ? specialty : payload.specialtyTags;
        const parts: string[] = [];
        if (nextTeam !== team) {
          parts.push(`Team: ${formatTeam(team)} → ${formatTeam(nextTeam)}`);
        }
        if (
          nextSpecialty.length !== specialty.length ||
          nextSpecialty.some((tag, index) => tag !== specialty[index])
        ) {
          parts.push(
            `Specialty: ${formatTagList(specialty)} → ${formatTagList(nextSpecialty)}`,
          );
        }
        team = nextTeam;
        specialty = [...nextSpecialty];
        // Nothing changed (a defensive no-op tag record): state the values.
        if (parts.length === 0) {
          parts.push(
            `Team: ${formatTeam(team)}; Specialty: ${formatTagList(specialty)}`,
          );
        }
        return parts.join("; ");
      }
    }
  });
}
