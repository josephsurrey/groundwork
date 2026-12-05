import { expandSchedule } from "./schedule-expansion";
import {
  validateNewSchedule,
  validateScheduleGeneration,
  validateScheduleUpdate,
} from "./schedule-validation";
import type { ValidatedScheduleUpdate } from "./schedule-validation";
import type {
  GroundworkCreateScheduleResult,
  GroundworkGetScheduleResult,
  GroundworkListSchedulesResult,
  GroundworkRetireScheduleResult,
  GroundworkRunScheduleGenerationResult,
  GroundworkSchedule,
  GroundworkScheduleWeekday,
  GroundworkSchedules,
  GroundworkUpdateScheduleResult,
} from "./schedule-types";
import { signedOut } from "./supabase-client";
import type {
  SupabaseDataClient,
  SupabaseScheduleInsert,
  SupabaseScheduleRow,
  SupabaseScheduleUpdate,
} from "./supabase-client";
import { newScheduleId, rowToTask } from "./supabase-rows";
import { normalizeIdentity } from "./task-validation";
import type {
  GroundworkConnectivity,
  GroundworkCreateTaskResult,
  GroundworkNewTask,
  GroundworkTask,
  GroundworkUser,
} from "./types";
import { DEFAULT_VILLAGE_KEY, GROUNDWORK_TASK_TEAMS } from "./types";

export interface SupabaseSchedulesDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  currentUser(): Promise<GroundworkUser | null>;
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

function isWeekday(value: number): value is GroundworkScheduleWeekday {
  return Number.isInteger(value) && value >= 1 && value <= 7;
}

/**
 * The validated update's domain keys are NOT row columns (specialtyTags,
 * zoneId, seasonStart, seasonEnd, intervalWeeks): spreading them into the
 * snake_case row update would send unknown fields to PostgREST and write
 * none of the intended columns (PGRST204 class), so each provided field is
 * carried across explicitly. Absent fields stay absent — the stored ones
 * survive (§7.17 correct-forward).
 */
function scheduleUpdateToRow(
  value: ValidatedScheduleUpdate,
  editedBy: string,
  editedAt: string,
): SupabaseScheduleUpdate {
  const changes: SupabaseScheduleUpdate = {
    edited_by: editedBy,
    edited_at: editedAt,
  };
  if (value.title !== undefined) changes.title = value.title;
  if (value.team !== undefined) changes.team = value.team;
  if (value.specialtyTags !== undefined) {
    changes.specialty_tags = value.specialtyTags;
  }
  if (value.zoneId !== undefined) changes.zone_id = value.zoneId;
  if (value.seasonStart !== undefined) changes.season_start = value.seasonStart;
  if (value.seasonEnd !== undefined) changes.season_end = value.seasonEnd;
  if (value.intervalWeeks !== undefined) {
    changes.interval_weeks = value.intervalWeeks;
  }
  if (value.weekdays !== undefined) changes.weekdays = value.weekdays;
  return changes;
}

/**
 * §8/M6 seasonal recurring schedules on the Supabase provider (F-062):
 * PM-gated create/edit/soft-retire, signed-in reads, one village-scoped
 * table (§7.15, migration 0007_schedules.sql). Schedules stay
 * ONLINE-managed — §7.9 enumerates the offline ops and schedule CRUD is
 * not one of them, so nothing here touches the outbox: offline attempts
 * are refused up front with a clear message instead of queueing a doomed
 * request (the F-045 zones precedent).
 */
export function createSupabaseSchedules(
  deps: SupabaseSchedulesDeps,
): GroundworkSchedules {
  const { client, connectivity, currentUser, createTask } = deps;

  const notManager = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const offline = (message: string) =>
    ({ ok: false, reason: "unavailable", message }) as const;

  function rowToSchedule(row: SupabaseScheduleRow): GroundworkSchedule {
    const schedule: GroundworkSchedule = {
      id: row.id,
      villageKey: row.village_key,
      title: row.title ?? "",
      seasonStart: row.season_start ?? "",
      seasonEnd: row.season_end ?? "",
      intervalWeeks: row.interval_weeks ?? 1,
      weekdays: (row.weekdays ?? []).filter(isWeekday),
      createdBy: row.created_by ?? "",
      createdAt: row.created_at ?? "",
      retired: row.retired ?? false,
    };
    const team = GROUNDWORK_TASK_TEAMS.find(
      (candidate) => candidate === row.team,
    );
    if (team !== undefined) schedule.team = team;
    const specialtyTags = (row.specialty_tags ?? []).filter(
      (tag) => tag.length > 0,
    );
    if (specialtyTags.length > 0) schedule.specialtyTags = specialtyTags;
    if (row.zone_id !== null && row.zone_id.length > 0) {
      schedule.zoneId = row.zone_id;
    }
    if (row.edited_by !== null && row.edited_by !== undefined) {
      schedule.editedBy = row.edited_by;
    }
    if (row.edited_at !== null && row.edited_at !== undefined) {
      schedule.editedAt = row.edited_at;
    }
    if (row.origin_proposal_id !== null && row.origin_proposal_id !== undefined) {
      schedule.originProposalId = row.origin_proposal_id;
    }
    return schedule;
  }

  async function readScheduleRow(id: string): Promise<SupabaseScheduleRow | null> {
    const { data, error } = await client
      .from("schedules")
      .select()
      .eq("id", id.trim())
      .eq("village_key", DEFAULT_VILLAGE_KEY);
    if (error !== null) {
      throw new Error(`Could not read the schedule: ${error.message}`);
    }
    return (data ?? [])[0] ?? null;
  }

  /**
   * The occurrences the run id has already materialized, read from the
   * tasks table itself (server truth — no side table): the idempotence
   * check behind spec AC 3. Provenance columns exist since migration 0007;
   * rowToTask maps a stored empty string to absent.
   */
  async function materializedOccurrences(
    scheduleId: string,
    runId: string,
  ): Promise<Set<string>> {
    const { data, error } = await client
      .from("tasks")
      .select()
      .eq("schedule_id", scheduleId)
      .eq("generation_run_id", runId);
    if (error !== null) {
      throw new Error(`Could not check the generation run: ${error.message}`);
    }
    const done = new Set<string>();
    for (const task of (data ?? []).map(rowToTask)) {
      if (task.scheduledFor !== undefined) done.add(task.scheduledFor);
    }
    return done;
  }

  return {
    /** Active (non-retired) schedules, title-ordered — the UI list (F-063). */
    async listSchedules(): Promise<GroundworkListSchedulesResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see schedules");
      if (!connectivity.online) {
        return offline(SCHEDULE_MESSAGES.offlineRead);
      }
      const { data, error } = await client
        .from("schedules")
        .select()
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .eq("retired", false)
        .order("title", { ascending: true });
      if (error !== null) {
        return offline(`Could not load schedules: ${error.message}`);
      }
      return { ok: true, schedules: (data ?? []).map(rowToSchedule) };
    },

    /** By-id lookup, INCLUDING retired schedules (§7.17 history by id). */
    async getSchedule(id): Promise<GroundworkGetScheduleResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see schedules");
      if (!connectivity.online) {
        return offline(SCHEDULE_MESSAGES.offlineRead);
      }
      let row: SupabaseScheduleRow | null;
      try {
        row = await readScheduleRow(id);
      } catch (error) {
        return offline(
          error instanceof Error
            ? error.message
            : "Could not load the schedule",
        );
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      return { ok: true, schedule: rowToSchedule(row) };
    },

    /** PM-only: define a new seasonal schedule. `options.proposalId` (F-064)
     * stamps the approving proposal's id on the row's audit provenance. */
    async createSchedule(
      input,
      options,
    ): Promise<GroundworkCreateScheduleResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to define schedules");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineWrite);
      const validated = validateNewSchedule(input);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const row: SupabaseScheduleInsert = {
        id: newScheduleId(),
        village_key: DEFAULT_VILLAGE_KEY,
        title: validated.value.title,
        team: validated.value.team ?? null,
        specialty_tags: validated.value.specialtyTags,
        zone_id: validated.value.zoneId ?? null,
        season_start: validated.value.seasonStart,
        season_end: validated.value.seasonEnd,
        interval_weeks: validated.value.intervalWeeks,
        weekdays: validated.value.weekdays,
        created_by: normalizeIdentity(user.email),
        created_at: new Date().toISOString(),
        edited_by: null,
        edited_at: null,
        // F-064: the approving proposal's id, null for direct PM writes
        // (the row keeps its 0007 shape plus the nullable provenance).
        origin_proposal_id: options?.proposalId ?? null,
        retired: false,
      };
      const { error } = await client.from("schedules").insert(row);
      if (error !== null) {
        return offline(`Could not save the schedule: ${error.message}`);
      }
      return { ok: true, schedule: rowToSchedule(row) };
    },

    /** PM-only: correct a schedule's fields (§7.17 correct-forward).
     * `options.proposalId` (F-064) stamps the approving proposal's id. */
    async updateSchedule(
      id,
      update,
      options,
    ): Promise<GroundworkUpdateScheduleResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to edit schedules");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineWrite);
      let row: SupabaseScheduleRow | null;
      try {
        row = await readScheduleRow(id);
      } catch (error) {
        return offline(
          error instanceof Error
            ? error.message
            : "Could not load the schedule",
        );
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      const schedule = rowToSchedule(row);
      const validated = validateScheduleUpdate(update, {
        seasonStart: schedule.seasonStart,
        seasonEnd: schedule.seasonEnd,
      });
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      // §7.17 correct-forward: provided fields overwrite; null clears
      // team/zoneId; absent tags/weekdays keep the stored ones.
      const changes = scheduleUpdateToRow(
        validated.value,
        normalizeIdentity(user.email),
        new Date().toISOString(),
      );
      // F-064: an approval-applied change stamps the proposal's id; direct
      // PM edits leave any prior provenance untouched (correct-forward —
      // only provided fields change, here and above).
      if (options?.proposalId !== undefined) {
        changes.origin_proposal_id = options.proposalId;
      }
      const { error } = await client
        .from("schedules")
        .update(changes)
        .eq("id", row.id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        return offline(`Could not save the schedule: ${error.message}`);
      }
      return {
        ok: true,
        schedule: rowToSchedule({ ...row, ...changes } as SupabaseScheduleRow),
      };
    },

    /** PM-only: soft-retire — out of active lists, resolvable by id (§7.17). */
    async retireSchedule(id): Promise<GroundworkRetireScheduleResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to manage schedules");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offline(SCHEDULE_MESSAGES.offlineWrite);
      let row: SupabaseScheduleRow | null;
      try {
        row = await readScheduleRow(id);
      } catch (error) {
        return offline(
          error instanceof Error
            ? error.message
            : "Could not load the schedule",
        );
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      const changes: SupabaseScheduleUpdate = {
        retired: true,
        edited_by: normalizeIdentity(user.email),
        edited_at: new Date().toISOString(),
      };
      const { error } = await client
        .from("schedules")
        .update(changes)
        .eq("id", row.id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        return offline(`Could not save the schedule: ${error.message}`);
      }
      return {
        ok: true,
        schedule: rowToSchedule({ ...row, ...changes } as SupabaseScheduleRow),
      };
    },

    /**
     * PM-only: materialize the schedule's occurrences inside the window as
     * real tasks carrying provenance (scheduleId, generationRunId,
     * scheduledFor), recorded in each task's created event (append-only,
     * §7.4). Idempotent per run id (spec AC 3): occurrences the tasks table
     * already holds for (scheduleId, runId) are skipped, so re-running the
     * same run id never duplicates instances.
     */
    async runScheduleGeneration(
      input,
    ): Promise<GroundworkRunScheduleGenerationResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to run generation");
      if (user.role !== "property-manager") {
        return notManager(SCHEDULE_MESSAGES.notManager);
      }
      if (!connectivity.online) {
        return offline(SCHEDULE_MESSAGES.offlineGeneration);
      }
      const validated = validateScheduleGeneration(input);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      let row: SupabaseScheduleRow | null;
      try {
        row = await readScheduleRow(validated.value.scheduleId);
      } catch (error) {
        return offline(
          error instanceof Error
            ? error.message
            : "Could not load the schedule",
        );
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: SCHEDULE_MESSAGES.notFound,
        };
      }
      const schedule = rowToSchedule(row);
      if (schedule.retired) {
        return { ok: false, reason: "invalid-input", message: "The schedule is retired" };
      }
      const runId = validated.value.runId ?? newScheduleId();
      let done: Set<string>;
      if (validated.value.runId === undefined) {
        // A minted run id is fresh by construction — nothing materialized.
        done = new Set<string>();
      } else {
        try {
          done = await materializedOccurrences(row.id, validated.value.runId);
        } catch (error) {
          return offline(
            error instanceof Error
              ? error.message
              : "Could not check the generation run",
          );
        }
      }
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
          // the succeeded ones skipped.
          return { ok: false, reason: created.reason, message: created.message };
        }
        generated.push(created.task);
      }
      return { ok: true, runId, generated, skipped };
    },
  };
}
