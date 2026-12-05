/**
 * §8/M6 seasonal recurring schedule types (F-062) — split out of types.ts
 * (the 700-line module budget, F-041) following the zone-types.ts (F-045)
 * and overlay-types.ts (F-047) precedent, and re-exported through the
 * public barrel (src/data/index.ts) like the zone/overlay validators are.
 */

import type { GroundworkTask, GroundworkTaskTeam } from "./types";

/**
 * The weekdays a schedule fires on, ISO-numbered (1 = Monday … 7 = Sunday)
 * — the human-facing numbering the schedule UI (F-063) shows; the expansion
 * engine (schedule-expansion.ts) maps them onto the occurrence math.
 */
export type GroundworkScheduleWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** The seven weekdays, canonical order (Monday-first). */
export const GROUNDWORK_SCHEDULE_WEEKDAYS: readonly GroundworkScheduleWeekday[] =
  [1, 2, 3, 4, 5, 6, 7];

/**
 * A seasonal recurring schedule (F-062, design doc §8 M6): PM-defined, it
 * expands into ordinary generated tasks carrying provenance. Village-scoped
 * (§7.15) with audit fields and a §7.17 soft-retire marker — retired
 * schedules are never deleted, they only drop out of the active listings.
 */
export interface GroundworkSchedule {
  id: string;
  villageKey: string;
  /** The generated tasks' description (and the UI label, F-063). */
  title: string;
  /** §7.3 team tag routing the generated tasks' queue; absent = untagged. */
  team?: GroundworkTaskTeam;
  /** §7.3 specialty tags copied onto every generated task. */
  specialtyTags?: string[];
  /** §7.6 zone/villa reference; absent = generated tasks carry no zone. */
  zoneId?: string;
  /** Inclusive season window as local dates (YYYY-MM-DD). */
  seasonStart: string;
  /** Inclusive season window end (YYYY-MM-DD); ≥ seasonStart. */
  seasonEnd: string;
  /** Weeks between occurrences (1 = weekly); anchored to seasonStart's week. */
  intervalWeeks: number;
  /** Which weekdays (ISO 1-7) the schedule fires on. */
  weekdays: GroundworkScheduleWeekday[];
  /** Email identity key of the PM who defined the schedule (§7.6). */
  createdBy: string;
  /** ISO timestamp of creation. */
  createdAt: string;
  /** Last edit's actor/timestamp (§7.17 correct-forward). */
  editedBy?: string;
  editedAt?: string;
  /**
   * F-064 provenance: the proposal whose approval created this schedule or
   * last applied changes to it — recorded in the schedule's audit fields
   * (createdBy/createdAt/editedBy/editedAt carry the rest of the trail).
   * Absent for schedules the PM defined or edited directly.
   */
  originProposalId?: string;
  /** §7.17 soft-retire marker; retired schedules stay resolvable by id. */
  retired: boolean;
}

/** Input for createSchedule (F-062): the schedule's definition fields. */
export interface GroundworkNewSchedule {
  title: string;
  team?: GroundworkTaskTeam;
  specialtyTags?: string[];
  zoneId?: string;
  seasonStart: string;
  seasonEnd: string;
  intervalWeeks: number;
  weekdays: GroundworkScheduleWeekday[];
}

/**
 * Input for updateSchedule (F-062, §7.17 correct-forward): each provided
 * field replaces the stored value; `team: null` untags and `zoneId: null`
 * clears the zone link (the updateTaskTags/F-048 null-clearing precedent).
 */
export interface GroundworkScheduleUpdate {
  title?: string;
  team?: GroundworkTaskTeam | null;
  specialtyTags?: string[];
  zoneId?: string | null;
  seasonStart?: string;
  seasonEnd?: string;
  intervalWeeks?: number;
  weekdays?: GroundworkScheduleWeekday[];
}

/** One deterministic occurrence the expansion engine produced (F-062). */
export interface GroundworkScheduleInstance {
  /** The occurrence's local date (YYYY-MM-DD), inside the season window. */
  scheduledFor: string;
}

/** Input for runScheduleGeneration (F-062): which schedule, which window. */
export interface GroundworkScheduleGenerationInput {
  scheduleId: string;
  /** Inclusive generation window as local dates (YYYY-MM-DD). */
  fromDate: string;
  toDate: string;
  /**
   * Client-chosen generation run id for idempotence — re-running the same
   * run id must not duplicate instances; minted when absent.
   */
  runId?: string;
}

/** Active (non-retired) schedules of the session's village, title-ordered. */
export type GroundworkListSchedulesResult =
  | { ok: true; schedules: GroundworkSchedule[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/** One schedule by id, INCLUDING retired rows (history stays inspectable). */
export type GroundworkGetScheduleResult =
  | { ok: true; schedule: GroundworkSchedule }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

export type GroundworkCreateScheduleResult =
  | { ok: true; schedule: GroundworkSchedule }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkUpdateScheduleResult =
  | { ok: true; schedule: GroundworkSchedule }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkRetireScheduleResult =
  | { ok: true; schedule: GroundworkSchedule }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/**
 * Result of one generation run (F-062): the materialized ordinary tasks
 * (through the provider's own createTask, so offline capture is unaffected)
 * and how many occurrences the run id had already materialized (idempotence
 * — re-running the same run id skips them).
 */
export type GroundworkRunScheduleGenerationResult =
  | {
      ok: true;
      runId: string;
      generated: GroundworkTask[];
      skipped: number;
    }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "invalid-input" | "unavailable";
      message: string;
    };

/**
 * §8/M6 schedules on the data seam (F-062): PM-gated CRUD + soft-retire
 * (same gating model as zones per the F-045 ratification — PM-only, no lead
 * role) plus the expansion engine's generation run. Schedules are
 * ONLINE-managed (the F-045 zones precedent: §7.9 enumerates the offline
 * ops and schedule CRUD is not one of them) — offline attempts are refused
 * up front with reason "unavailable", and nothing schedule-related rides
 * the outbox. Generated tasks are ordinary tasks and ARE affected by M4
 * offline capture as usual.
 */
export interface GroundworkSchedules {
  /** Active (non-retired) schedules — the scheduling UI's list (F-063). */
  listSchedules(): Promise<GroundworkListSchedulesResult>;
  /** By-id lookup, including retired schedules (§7.17 history by id). */
  getSchedule(id: string): Promise<GroundworkGetScheduleResult>;
  /** PM-only: define a new seasonal schedule. `options.proposalId` (F-064)
   * stamps the approving proposal's id on the created schedule's audit
   * provenance — the same method the proposal flow applies through. */
  createSchedule(
    input: GroundworkNewSchedule,
    options?: { proposalId?: string },
  ): Promise<GroundworkCreateScheduleResult>;
  /** PM-only: correct a schedule's fields (§7.17 correct-forward).
   * `options.proposalId` (F-064) stamps the approving proposal's id on the
   * updated schedule's audit provenance. */
  updateSchedule(
    id: string,
    update: GroundworkScheduleUpdate,
    options?: { proposalId?: string },
  ): Promise<GroundworkUpdateScheduleResult>;
  /** PM-only: soft-retire — out of active lists, resolvable by id (§7.17). */
  retireSchedule(id: string): Promise<GroundworkRetireScheduleResult>;
  /**
   * PM-only: materialize the schedule's occurrences inside the window as
   * real tasks carrying provenance (scheduleId, generationRunId,
   * scheduledFor), recorded in each task's created event (append-only,
   * §7.4). Idempotent per run id: re-running skips already-materialized
   * occurrences.
   */
  runScheduleGeneration(
    input: GroundworkScheduleGenerationInput,
  ): Promise<GroundworkRunScheduleGenerationResult>;
}

/** Title bound (the zone/villa name precedent, zone-validation). */
export const SCHEDULE_TITLE_MAX_LENGTH = 200;

/** Weeks between occurrences (1 = weekly … 52 = yearly-ish). */
export const SCHEDULE_INTERVAL_MIN_WEEKS = 1;
export const SCHEDULE_INTERVAL_MAX_WEEKS = 52;
