/**
 * §8/M6 schedule input validation (F-062) — the shape/normalization rules
 * both adapters enforce before persisting a schedule (the zone-validation
 * precedent, F-045). Refusal messages are schedule-form copy: short, plain,
 * glove-friendly (design doc §11).
 */

import { localDayNumber } from "./schedule-expansion";
import type {
  GroundworkNewSchedule,
  GroundworkScheduleGenerationInput,
  GroundworkScheduleUpdate,
  GroundworkScheduleWeekday,
} from "./schedule-types";
import {
  GROUNDWORK_SCHEDULE_WEEKDAYS,
  SCHEDULE_INTERVAL_MAX_WEEKS,
  SCHEDULE_INTERVAL_MIN_WEEKS,
  SCHEDULE_TITLE_MAX_LENGTH,
} from "./schedule-types";
import {
  TASK_SPECIALTY_TAG_MAX_COUNT,
  TASK_SPECIALTY_TAG_MAX_LENGTH,
} from "./task-validation";
import type { GroundworkTaskTeam } from "./types";
import { GROUNDWORK_TASK_TEAMS } from "./types";

/** The normalized createSchedule input both adapters persist. */
export interface ValidatedNewSchedule {
  title: string;
  team?: GroundworkTaskTeam;
  specialtyTags: string[];
  zoneId?: string;
  seasonStart: string;
  seasonEnd: string;
  intervalWeeks: number;
  weekdays: GroundworkScheduleWeekday[];
}

export type ValidatedScheduleResult =
  | { ok: true; value: ValidatedNewSchedule }
  | { ok: false; message: string };

/** The normalized updateSchedule input; null clears team/zoneId. */
export interface ValidatedScheduleUpdate {
  title?: string;
  team?: GroundworkTaskTeam | null;
  specialtyTags?: string[];
  zoneId?: string | null;
  seasonStart?: string;
  seasonEnd?: string;
  intervalWeeks?: number;
  weekdays?: GroundworkScheduleWeekday[];
}

function trimOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

/** Refusal for a specialty-tags input that is not a list of strings (the
 * seam contract: a non-string tag would otherwise crash a naive trim —
 * the validateTaskZoneId(42) defensive-refusal precedent). */
const TAG_LIST_MESSAGE = "Use a list of specialty tags";

/** Validates and normalizes a specialty-tag list: strings only, trimmed,
 * empties dropped, the task-validation caps enforced. Shared by the create
 * and update paths so the two refuse identically. */
function validateSpecialtyTags(
  tags: unknown,
): { ok: true; tags: string[] } | { ok: false; message: string } {
  if (!Array.isArray(tags)) {
    return { ok: false, message: TAG_LIST_MESSAGE };
  }
  const validated: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") {
      return { ok: false, message: TAG_LIST_MESSAGE };
    }
    const trimmed = trimOrUndefined(tag);
    if (trimmed === undefined) continue;
    if (trimmed.length > TASK_SPECIALTY_TAG_MAX_LENGTH) {
      return {
        ok: false,
        message: `Keep specialty tags within ${TASK_SPECIALTY_TAG_MAX_LENGTH} characters`,
      };
    }
    validated.push(trimmed);
  }
  if (validated.length > TASK_SPECIALTY_TAG_MAX_COUNT) {
    return {
      ok: false,
      message: `Use at most ${TASK_SPECIALTY_TAG_MAX_COUNT} specialty tags`,
    };
  }
  return { ok: true, tags: validated };
}

function validateTitle(title: unknown): string | null {
  if (typeof title !== "string" || title.trim().length === 0) {
    return "Name the schedule";
  }
  if (title.trim().length > SCHEDULE_TITLE_MAX_LENGTH) {
    return `Keep the schedule name within ${SCHEDULE_TITLE_MAX_LENGTH} characters`;
  }
  return null;
}

function validateWeekdays(weekdays: unknown): string | null {
  if (!Array.isArray(weekdays) || weekdays.length === 0) {
    return "Choose at least one weekday";
  }
  if (new Set(weekdays).size !== weekdays.length) {
    return "Choose each weekday once";
  }
  for (const weekday of weekdays) {
    if (!GROUNDWORK_SCHEDULE_WEEKDAYS.includes(weekday)) {
      return "Choose a valid weekday";
    }
  }
  return null;
}

function validateSeasonWindow(
  seasonStart: string,
  seasonEnd: string,
): string | null {
  if (localDayNumber(seasonStart) === null) {
    return "Enter the season start date";
  }
  if (localDayNumber(seasonEnd) === null) {
    return "Enter the season end date";
  }
  if (seasonStart > seasonEnd) {
    return "The season must start on or before its end";
  }
  return null;
}

/** Validates and normalizes a new schedule's definition fields. */
export function validateNewSchedule(
  input: GroundworkNewSchedule,
): ValidatedScheduleResult {
  if (input === null || typeof input !== "object") {
    return { ok: false, message: "Name the schedule" };
  }
  const titleRefusal = validateTitle(input.title);
  if (titleRefusal !== null) return { ok: false, message: titleRefusal };
  const team = input.team;
  if (
    team !== undefined &&
    !GROUNDWORK_TASK_TEAMS.includes(team)
  ) {
    return { ok: false, message: "Choose a valid team" };
  }
  const specialtyTagsResult = validateSpecialtyTags(
    input.specialtyTags ?? [],
  );
  if (!specialtyTagsResult.ok) {
    return { ok: false, message: specialtyTagsResult.message };
  }
  const specialtyTags = specialtyTagsResult.tags;
  const zoneId = trimOrUndefined(input.zoneId);
  const seasonStart = input.seasonStart;
  const seasonEnd = input.seasonEnd;
  const windowRefusal = validateSeasonWindow(seasonStart, seasonEnd);
  if (windowRefusal !== null) return { ok: false, message: windowRefusal };
  const intervalWeeks = input.intervalWeeks;
  if (
    typeof intervalWeeks !== "number" ||
    !Number.isInteger(intervalWeeks) ||
    intervalWeeks < SCHEDULE_INTERVAL_MIN_WEEKS ||
    intervalWeeks > SCHEDULE_INTERVAL_MAX_WEEKS
  ) {
    return {
      ok: false,
      message: `Generate every ${SCHEDULE_INTERVAL_MIN_WEEKS}-${SCHEDULE_INTERVAL_MAX_WEEKS} weeks`,
    };
  }
  const weekdaysRefusal = validateWeekdays(input.weekdays);
  if (weekdaysRefusal !== null) {
    return { ok: false, message: weekdaysRefusal };
  }
  return {
    ok: true,
    value: {
      title: input.title.trim(),
      ...(team === undefined ? {} : { team }),
      specialtyTags,
      ...(zoneId === undefined ? {} : { zoneId }),
      seasonStart,
      seasonEnd,
      intervalWeeks,
      weekdays: [...input.weekdays],
    },
  };
}

/**
 * Validates an updateSchedule call against the schedule's current season
 * window (the validateZoneUpdate(update, kind) precedent): each provided
 * field is validated on its own, and a one-sided date edit must keep the
 * window ordered (start ≤ end) against the stored counterpart.
 */
export function validateScheduleUpdate(
  update: GroundworkScheduleUpdate,
  current: { seasonStart: string; seasonEnd: string },
): { ok: true; value: ValidatedScheduleUpdate } | { ok: false; message: string } {
  if (update === null || typeof update !== "object") {
    return { ok: false, message: "Name the schedule" };
  }
  const validated: ValidatedScheduleUpdate = {};
  if (update.title !== undefined) {
    const titleRefusal = validateTitle(update.title);
    if (titleRefusal !== null) return { ok: false, message: titleRefusal };
    validated.title = update.title.trim();
  }
  if (update.team !== undefined && update.team !== null) {
    if (!GROUNDWORK_TASK_TEAMS.includes(update.team)) {
      return { ok: false, message: "Choose a valid team" };
    }
    validated.team = update.team;
  } else if (update.team === null) {
    validated.team = null;
  }
  if (update.specialtyTags !== undefined) {
    const specialtyTagsResult = validateSpecialtyTags(update.specialtyTags);
    if (!specialtyTagsResult.ok) {
      return { ok: false, message: specialtyTagsResult.message };
    }
    validated.specialtyTags = specialtyTagsResult.tags;
  }
  if (update.zoneId !== undefined && update.zoneId !== null) {
    const zoneId = trimOrUndefined(update.zoneId);
    if (zoneId === undefined) {
      return { ok: false, message: "Choose a valid zone" };
    }
    validated.zoneId = zoneId;
  } else if (update.zoneId === null) {
    validated.zoneId = null;
  }
  if (update.seasonStart !== undefined || update.seasonEnd !== undefined) {
    const seasonStart = update.seasonStart ?? current.seasonStart;
    const seasonEnd = update.seasonEnd ?? current.seasonEnd;
    const windowRefusal = validateSeasonWindow(seasonStart, seasonEnd);
    if (windowRefusal !== null) return { ok: false, message: windowRefusal };
    if (update.seasonStart !== undefined) validated.seasonStart = seasonStart;
    if (update.seasonEnd !== undefined) validated.seasonEnd = seasonEnd;
  }
  if (update.intervalWeeks !== undefined) {
    const intervalWeeks = update.intervalWeeks;
    if (
      typeof intervalWeeks !== "number" ||
      !Number.isInteger(intervalWeeks) ||
      intervalWeeks < SCHEDULE_INTERVAL_MIN_WEEKS ||
      intervalWeeks > SCHEDULE_INTERVAL_MAX_WEEKS
    ) {
      return {
        ok: false,
        message: `Generate every ${SCHEDULE_INTERVAL_MIN_WEEKS}-${SCHEDULE_INTERVAL_MAX_WEEKS} weeks`,
      };
    }
    validated.intervalWeeks = intervalWeeks;
  }
  if (update.weekdays !== undefined) {
    const weekdaysRefusal = validateWeekdays(update.weekdays);
    if (weekdaysRefusal !== null) return { ok: false, message: weekdaysRefusal };
    validated.weekdays = [...update.weekdays];
  }
  return { ok: true, value: validated };
}

/**
 * Validates a generation run's input (F-062): the schedule id, the window's
 * local dates (ordered), and the optional run id.
 */
export function validateScheduleGeneration(
  input: GroundworkScheduleGenerationInput,
): {
  ok: true;
  value: { scheduleId: string; fromDate: string; toDate: string; runId?: string };
} | { ok: false; message: string } {
  const scheduleId = trimOrUndefined(input?.scheduleId);
  if (scheduleId === undefined) {
    return { ok: false, message: "Choose a schedule" };
  }
  if (localDayNumber(input.fromDate) === null) {
    return { ok: false, message: "Enter the generation start date" };
  }
  if (localDayNumber(input.toDate) === null) {
    return { ok: false, message: "Enter the generation end date" };
  }
  if (input.fromDate > input.toDate) {
    return { ok: false, message: "The window must start on or before its end" };
  }
  const runId = trimOrUndefined(input.runId);
  return {
    ok: true,
    value: {
      scheduleId,
      fromDate: input.fromDate,
      toDate: input.toDate,
      ...(runId === undefined ? {} : { runId }),
    },
  };
}
