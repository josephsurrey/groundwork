/**
 * §8/M6 expansion engine (F-062) — the pure, seam-level math that turns a
 * seasonal recurring schedule into deterministic task instances. No I/O, no
 * clock, no provider: the same (schedule, window) input always expands to
 * the same instance set, so the generation runs are reproducible and the
 * tests pin the exact occurrences.
 */

import type {
  GroundworkSchedule,
  GroundworkScheduleInstance,
  GroundworkScheduleWeekday,
} from "./schedule-types";

const MS_PER_DAY = 86_400_000;

/**
 * Days since 1970-01-01 for a local YYYY-MM-DD date; null when malformed or
 * impossible (month 13, day 32…). The UTC math is deliberate: local dates
 * are calendar dates (single-village local time, §8) — no timezone, no DST.
 */
export function localDayNumber(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const utc = Date.UTC(year, month - 1, day);
  // Round-trip guard: 2026-02-30 must not silently become 2026-03-02.
  return new Date(utc).toISOString().slice(0, 10) === date
    ? Math.round(utc / MS_PER_DAY)
    : null;
}

/** A day number back to its YYYY-MM-DD local date. */
export function dayToLocalDate(day: number): string {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The ISO weekday (1 = Monday … 7 = Sunday) of a day number. */
export function isoWeekday(day: number): GroundworkScheduleWeekday {
  const jsDay = new Date(day * MS_PER_DAY).getUTCDay(); // 0 = Sunday
  return (jsDay === 0 ? 7 : jsDay) as GroundworkScheduleWeekday;
}

/**
 * Expands one schedule into its occurrences inside [fromDate, toDate]
 * (inclusive local dates, YYYY-MM-DD), clipped to the schedule's inclusive
 * season window. An occurrence fires on a listed weekday (ISO 1-7) whose
 * week — counted from seasonStart's week — is a multiple of intervalWeeks
 * (1 = every week). Returns the occurrences date-ascending; malformed dates
 * or an empty weekday set expand to nothing.
 */
export function expandSchedule(
  schedule: GroundworkSchedule,
  fromDate: string,
  toDate: string,
): GroundworkScheduleInstance[] {
  const seasonStart = localDayNumber(schedule.seasonStart);
  const seasonEnd = localDayNumber(schedule.seasonEnd);
  const from = localDayNumber(fromDate);
  const to = localDayNumber(toDate);
  if (
    seasonStart === null ||
    seasonEnd === null ||
    from === null ||
    to === null
  ) {
    return [];
  }
  const interval = Math.max(1, Math.floor(schedule.intervalWeeks || 1));
  const weekdays = new Set(schedule.weekdays);
  const instances: GroundworkScheduleInstance[] = [];
  for (
    let day = Math.max(from, seasonStart);
    day <= Math.min(to, seasonEnd);
    day += 1
  ) {
    if (!weekdays.has(isoWeekday(day))) continue;
    // The week grid anchors on seasonStart's week, so occurrences stay
    // intervalWeeks apart for the schedule's whole life (season shifts
    // never re-phase them).
    if (Math.floor((day - seasonStart) / 7) % interval !== 0) continue;
    instances.push({ scheduledFor: dayToLocalDate(day) });
  }
  return instances;
}
