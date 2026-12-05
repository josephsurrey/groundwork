/**
 * Schedules screen view-model helpers (F-063, §8/M6): the pure, seam-level
 * math behind the generated-tasks-ahead view — the horizon window, the
 * Monday-based week grouping, and the row copy (recurrence summary). No
 * React, no I/O: the same (tasks, today) input always produces the same
 * groups, so the tests pin the exact week layout. The date math rides the
 * expansion engine's local-day helpers (schedule-expansion.ts) — local
 * calendar dates, no timezone, no DST (§8).
 */

import {
  dayToLocalDate,
  isoWeekday,
  localDayNumber,
} from "./data/schedule-expansion";
import type { GroundworkSchedule } from "./data/schedule-types";
import type { GroundworkTask } from "./data/types";

/**
 * The ahead view's default horizon: the next 4 weeks including today.
 * PLANNER DEFAULT (F-063 deliverable 2) — flagged for PM ratification at
 * the M6 stage review per the spec's HUMAN REVIEW note; not a design-doc
 * decision.
 */
export const AHEAD_HORIZON_WEEKS = 4;

/** The horizon's inclusive [from, to] local dates (YYYY-MM-DD). */
export interface AheadHorizon {
  from: string;
  to: string;
}

/** The three-letter weekday labels, ISO order (Monday-first). */
export const WEEKDAY_LABELS: readonly string[] = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
];

/** The device's local date as YYYY-MM-DD (the horizon's anchor). */
export function localToday(now: Date = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * The inclusive horizon window from `today`: `weeks` calendar weeks
 * (7 days each), today itself included — 4 weeks = 28 days.
 */
export function aheadHorizon(
  today: string,
  weeks: number = AHEAD_HORIZON_WEEKS,
): AheadHorizon {
  const from = localDayNumber(today);
  if (from === null) {
    throw new Error(`Invalid date: ${today}`);
  }
  return {
    from: today,
    to: dayToLocalDate(from + weeks * 7 - 1),
  };
}

/** The Monday starting the week containing `date` (YYYY-MM-DD). */
export function weekStartDate(date: string): string | null {
  const day = localDayNumber(date);
  if (day === null) return null;
  return dayToLocalDate(day - (isoWeekday(day) - 1));
}

/** One week's bucket of the ahead view. */
export interface AheadWeek {
  /** The week's Monday (YYYY-MM-DD) — the group's heading date. */
  weekStart: string;
  tasks: GroundworkTask[];
}

/** A generated task whose occurrence date falls inside the horizon. */
type AheadTask = GroundworkTask & {
  scheduleId: string;
  scheduledFor: string;
};

function isAheadTask(task: GroundworkTask, horizon: AheadHorizon): task is AheadTask {
  return (
    task.scheduleId !== undefined &&
    task.scheduledFor !== undefined &&
    task.scheduledFor >= horizon.from &&
    task.scheduledFor <= horizon.to
  );
}

/**
 * The ahead view's rows (F-063 deliverable 2): generated tasks (provenance
 * carried) whose occurrence date falls inside the horizon, grouped into
 * Monday-based weeks (matching the schedule weekdays' ISO numbering),
 * weeks ascending, date-ascending within a week (id as the tie-break).
 * Generated tasks are ordinary tasks, so a completed one stays listed with
 * its status — the view projects what was scheduled, not just what is open.
 */
export function aheadWeeks(
  tasks: readonly GroundworkTask[],
  horizon: AheadHorizon,
): AheadWeek[] {
  const ahead = tasks
    .filter((task) => isAheadTask(task, horizon))
    .sort((a, b) =>
      a.scheduledFor === b.scheduledFor
        ? a.id.localeCompare(b.id)
        : a.scheduledFor < b.scheduledFor
          ? -1
          : 1,
    );
  const weeks: AheadWeek[] = [];
  for (const task of ahead) {
    const weekStart = weekStartDate(task.scheduledFor);
    if (weekStart === null) continue;
    const last = weeks[weeks.length - 1];
    if (last !== undefined && last.weekStart === weekStart) {
      last.tasks.push(task);
    } else {
      weeks.push({ weekStart, tasks: [task] });
    }
  }
  return weeks;
}

/** The schedule row's recurrence summary: "Every 2 weeks on Mon, Thu". */
export function recurrenceSummary(
  schedule: Pick<GroundworkSchedule, "intervalWeeks" | "weekdays">,
): string {
  const days = [...schedule.weekdays]
    .sort((a, b) => a - b)
    .map((weekday) => WEEKDAY_LABELS[weekday - 1])
    .join(", ");
  return schedule.intervalWeeks === 1
    ? `Every week on ${days}`
    : `Every ${schedule.intervalWeeks} weeks on ${days}`;
}
