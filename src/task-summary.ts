/**
 * Human one-line summaries for captured tasks (F-011): shared by the
 * capture confirmation and the recent-captures list so both screens
 * describe the same persisted task in the same words. Pure functions —
 * no seam access, no browser APIs beyond Date parsing.
 */
import type { GroundworkTaskLocation } from "./data/types";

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
