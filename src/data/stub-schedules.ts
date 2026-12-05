import { expandSchedule } from "./schedule-expansion";
import {
  validateNewSchedule,
  validateScheduleGeneration,
  validateScheduleUpdate,
} from "./schedule-validation";
import type {
  GroundworkCreateScheduleResult,
  GroundworkGetScheduleResult,
  GroundworkListSchedulesResult,
  GroundworkRetireScheduleResult,
  GroundworkRunScheduleGenerationResult,
  GroundworkSchedule,
  GroundworkSchedules,
  GroundworkUpdateScheduleResult,
} from "./schedule-types";
import { normalizeIdentity } from "./task-validation";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type {
  GroundworkConnectivity,
  GroundworkCreateTaskResult,
  GroundworkNewTask,
  GroundworkTask,
  GroundworkUser,
} from "./types";

export interface StubSchedulesDeps {
  /** The signed-in caller, for attribution and PM gating (F-003). */
  currentUser(): GroundworkUser | null;
  /** The stub's injectable clock (same `now` the rest of the stub uses). */
  now(): string;
  /**
   * Schedules stay online-managed (the F-045 zones precedent, spec AC 5):
   * the stub's injectable connectivity gates the online-managed surface
   * with the same deterministic `unavailable` refusals the Supabase
   * adapter returns.
   */
  connectivity: GroundworkConnectivity;
  /**
   * Generated tasks materialize through the SAME createTask every capture
   * uses — they are ordinary tasks (offline capture unaffected); the
   * schedules slice is the only writer of provenance (F-062).
   */
  createTask(input: GroundworkNewTask): Promise<GroundworkCreateTaskResult>;
}

const SCHEDULE_MESSAGES = {
  offlineRead: "Schedules are unavailable offline",
  offlineWrite: "Schedules are managed online; reconnect to edit schedules",
  offlineGeneration:
    "Schedules are managed online; reconnect to run generation",
  notFound: "No schedule found for this id",
  notManager: "Only the property manager can manage schedules",
} as const;

/**
 * §8/M6 seasonal recurring schedules on the stub provider (F-062):
 * deterministic in-memory state with the exact contract the Supabase
 * adapter implements — PM-gated CRUD + soft-retire (the F-045 zones
 * gating model), village-scoped rows (§7.15), §7.17 soft-retire without
 * deletion, and online-managed `unavailable` refusals (spec AC 5).
 */
export function createStubSchedules(deps: StubSchedulesDeps): GroundworkSchedules {
  const { currentUser, now, connectivity, createTask } = deps;

  /** In-memory schedule records (F-062), insertion-ordered; ids minted here. */
  const schedules: GroundworkSchedule[] = [];
  let scheduleSequence = 0;
  let runSequence = 0;

  /**
   * Occurrences already materialized per (scheduleId, runId) — the stub's
   * idempotence truth: re-running the same run id skips them. The
   * schedules slice is the only provenance writer (task-validation), so
   * this registry mirrors the tasks the seam holds; the Supabase adapter
   * reads the same truth from the tasks table instead.
   */
  const materialized = new Map<string, Set<string>>();

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const notManager = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

  const offline = (message: string) =>
    ({ ok: false, reason: "unavailable", message }) as const;

  /** Fresh copies of schedule records: callers never hold the shared state. */
  function copySchedule(schedule: GroundworkSchedule): GroundworkSchedule {
    return {
      ...schedule,
      ...(schedule.specialtyTags === undefined
        ? {}
        : { specialtyTags: [...schedule.specialtyTags] }),
      weekdays: [...schedule.weekdays],
    };
  }

  /** Village-scoped schedule lookup by id (§7.15), retired rows included. */
  function findSchedule(id: string): GroundworkSchedule | undefined {
    const normalized = id.trim();
    return schedules.find(
      (schedule) =>
        schedule.id === normalized &&
        schedule.villageKey === DEFAULT_VILLAGE_KEY,
    );
  }

  /** Idempotence key: one run id per schedule (run ids are not global). */
  function materializedKey(scheduleId: string, runId: string): string {
    return `${scheduleId}|${runId}`;
  }

  return {
    async listSchedules(): Promise<GroundworkListSchedulesResult> {
      if (currentUser() === null) return signedOut("Sign in to see schedules");
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineRead);
      const active = schedules
        .filter(
          (schedule) =>
            schedule.villageKey === DEFAULT_VILLAGE_KEY && !schedule.retired,
        )
        .sort((a, b) =>
          a.title === b.title
            ? a.id.localeCompare(b.id)
            : a.title.localeCompare(b.title),
        )
        .map(copySchedule);
      return { ok: true, schedules: active };
    },

    async getSchedule(id): Promise<GroundworkGetScheduleResult> {
      if (currentUser() === null) return signedOut("Sign in to see schedules");
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineRead);
      const schedule = findSchedule(id);
      if (schedule === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      // Retired schedules resolve here too (§7.17: history stays
      // inspectable).
      return { ok: true, schedule: copySchedule(schedule) };
    },

    async createSchedule(
      input,
      options,
    ): Promise<GroundworkCreateScheduleResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to define schedules");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineWrite);
      const validated = validateNewSchedule(input);
      if (!validated.ok) return invalid(validated.message);
      scheduleSequence += 1;
      const schedule: GroundworkSchedule = {
        id: `schedule-${String(scheduleSequence).padStart(4, "0")}`,
        villageKey: DEFAULT_VILLAGE_KEY,
        title: validated.value.title,
        ...(validated.value.team === undefined ? {} : { team: validated.value.team }),
        ...(validated.value.specialtyTags.length > 0
          ? { specialtyTags: validated.value.specialtyTags }
          : {}),
        ...(validated.value.zoneId === undefined ? {} : { zoneId: validated.value.zoneId }),
        seasonStart: validated.value.seasonStart,
        seasonEnd: validated.value.seasonEnd,
        intervalWeeks: validated.value.intervalWeeks,
        weekdays: validated.value.weekdays,
        createdBy: normalizeIdentity(user.email),
        createdAt: now(),
        // F-064: the approving proposal's id, when the call came through
        // the proposal flow's approval (absent for direct PM writes).
        ...(options?.proposalId === undefined
          ? {}
          : { originProposalId: options.proposalId }),
        retired: false,
      };
      schedules.push(schedule);
      return { ok: true, schedule: copySchedule(schedule) };
    },

    async updateSchedule(
      id,
      update,
      options,
    ): Promise<GroundworkUpdateScheduleResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to edit schedules");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineWrite);
      const schedule = findSchedule(id);
      if (schedule === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      const validated = validateScheduleUpdate(update, {
        seasonStart: schedule.seasonStart,
        seasonEnd: schedule.seasonEnd,
      });
      if (!validated.ok) return invalid(validated.message);
      // §7.17 correct-forward: each provided field overwrites the stored
      // one; the audit fields keep who changed what visible.
      if (validated.value.title !== undefined) schedule.title = validated.value.title;
      if (validated.value.team !== undefined) {
        if (validated.value.team === null) {
          delete schedule.team;
        } else {
          schedule.team = validated.value.team;
        }
      }
      if (validated.value.specialtyTags !== undefined) {
        if (validated.value.specialtyTags.length > 0) {
          schedule.specialtyTags = validated.value.specialtyTags;
        } else {
          delete schedule.specialtyTags;
        }
      }
      if (validated.value.zoneId !== undefined) {
        if (validated.value.zoneId === null) {
          delete schedule.zoneId;
        } else {
          schedule.zoneId = validated.value.zoneId;
        }
      }
      if (validated.value.seasonStart !== undefined) {
        schedule.seasonStart = validated.value.seasonStart;
      }
      if (validated.value.seasonEnd !== undefined) {
        schedule.seasonEnd = validated.value.seasonEnd;
      }
      if (validated.value.intervalWeeks !== undefined) {
        schedule.intervalWeeks = validated.value.intervalWeeks;
      }
      if (validated.value.weekdays !== undefined) {
        schedule.weekdays = validated.value.weekdays;
      }
      schedule.editedBy = normalizeIdentity(user.email);
      schedule.editedAt = now();
      // F-064: an approval-applied change stamps the proposal's id on the
      // schedule's audit provenance; direct PM edits leave any prior
      // provenance untouched.
      if (options?.proposalId !== undefined) {
        schedule.originProposalId = options.proposalId;
      }
      return { ok: true, schedule: copySchedule(schedule) };
    },

    async retireSchedule(id): Promise<GroundworkRetireScheduleResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to manage schedules");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineWrite);
      const schedule = findSchedule(id);
      if (schedule === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      // §7.17 soft-retire: nothing is destroyed — the marker drops the
      // schedule out of the active listings while it stays resolvable by id.
      schedule.retired = true;
      schedule.editedBy = normalizeIdentity(user.email);
      schedule.editedAt = now();
      return { ok: true, schedule: copySchedule(schedule) };
    },

    async runScheduleGeneration(
      input,
    ): Promise<GroundworkRunScheduleGenerationResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to run generation");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) {
        return offline(SCHEDULE_MESSAGES.offlineGeneration);
      }
      const validated = validateScheduleGeneration(input);
      if (!validated.ok) return invalid(validated.message);
      const schedule = findSchedule(validated.value.scheduleId);
      if (schedule === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      if (schedule.retired) {
        return invalid("The schedule is retired");
      }
      const runId =
        validated.value.runId ?? `run-${String(++runSequence).padStart(4, "0")}`;
      const key = materializedKey(schedule.id, runId);
      const done = materialized.get(key) ?? new Set<string>();
      const generated: GroundworkTask[] = [];
      let skipped = 0;
      for (const occurrence of expandSchedule(
        schedule,
        validated.value.fromDate,
        validated.value.toDate,
      )) {
        if (done.has(occurrence.scheduledFor)) {
          skipped += 1;
          continue;
        }
        const created = await createTask({
          description: schedule.title,
          ...(schedule.team === undefined ? {} : { team: schedule.team }),
          ...(schedule.specialtyTags === undefined
            ? {}
            : { specialtyTags: [...schedule.specialtyTags] }),
          ...(schedule.zoneId === undefined ? {} : { zoneId: schedule.zoneId }),
          scheduleId: schedule.id,
          generationRunId: runId,
          scheduledFor: occurrence.scheduledFor,
        });
        if (!created.ok) {
          // The occurrences already materialized stay (append-only); the
          // run id stays re-runnable — the failed occurrence is retried,
          // the succeeded ones skipped. Progress persists on the error
          // path too: a first run's mid-loop failure must not lose the
          // registry, or a re-run would duplicate the succeeded ones.
          materialized.set(key, done);
          return { ok: false, reason: created.reason, message: created.message };
        }
        done.add(occurrence.scheduledFor);
        generated.push(created.task);
      }
      materialized.set(key, done);
      return { ok: true, runId, generated, skipped };
    },
  };
}
