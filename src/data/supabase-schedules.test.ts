import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseAuthSession,
  SupabaseScheduleInsert,
  SupabaseScheduleRow,
  SupabaseScheduleUpdate,
  SupabaseTaskRow,
} from "./supabase-client";import type { SupabaseDataClient } from "./supabase";
import { createSupabaseData } from "./supabase";
import type { GroundworkConnectivity } from "./types";

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

/** Deterministic manual connectivity (schedules stay online-managed). */
function manualConnectivity(online: boolean): GroundworkConnectivity & {
  setOnline(online: boolean): void;
} {
  let state = online;
  return {
    get online() {
      return state;
    },
    setOnline(next: boolean) {
      state = next;
    },
    onChange: () => () => {},
  };
}

function pmSession(): SupabaseAuthSession {
  // app_metadata.role is the authoritative role source (F-003 amendment,
  // 2026-11-30); user_metadata is display-only.
  return {
    user: {
      email: "pm@groundwork.test",
      app_metadata: { role: "property-manager" },
      user_metadata: { display_name: "Pat Manager", role: "gardening-team" },
    },
  };
}

function gardenerSession(): SupabaseAuthSession {
  return {
    user: {
      email: "gardener@groundwork.test",
      app_metadata: { role: "gardening-team" },
    },
  };
}

function lawnSession(): SupabaseAuthSession {
  return {
    user: {
      email: "lawn@groundwork.test",
      app_metadata: { role: "lawn-team" },
    },
  };
}

/**
 * A stateful mock (no network): schedule/task/event rows land in memory and
 * selects filter by the accumulated eq pairs, so the generation run's
 * idempotence check (tasks where schedule_id + generation_run_id) sees the
 * rows its own createTask calls inserted — the server-truth behavior the
 * real tables give.
 */
function mockClient(
  options: { session?: SupabaseAuthSession | null } = {},
) {
  const getSession = vi.fn(() =>
    Promise.resolve({
      data: { session: options.session ?? null },
      error: null,
    }),
  );
  const scheduleRows: SupabaseScheduleRow[] = [];
  const taskRows: SupabaseTaskRow[] = [];
  const eventRows: {
    id: string;
    task_id: string;
    village_key: string;
    type: string;
    actor_id: string;
    at: string;
    payload: Record<string, unknown>;
  }[] = [];

  const scheduleInsert = vi.fn((row: SupabaseScheduleInsert) => {
    scheduleRows.push(row);
    return Promise.resolve({ error: null });
  });

  const scheduleUpdate = vi.fn((changes: SupabaseScheduleUpdate) => {
    const pairs: Array<[string, string | boolean]> = [];
    const updateQuery = {
      eq(column: string, value: string | boolean) {
        pairs.push([column, value]);
        return updateQuery;
      },
      then(
        onFulfilled: (value: { error: null }) => unknown,
        onRejected: (reason: unknown) => unknown,
      ) {
        for (const row of scheduleRows) {
          if (
            pairs.every(
              ([column, value]) =>
                (row as unknown as Record<string, unknown>)[column] === value,
            )
          ) {
            Object.assign(row, changes);
          }
        }
        return Promise.resolve({ error: null }).then(onFulfilled, onRejected);
      },
    };
    return updateQuery;
  });

  /** A select query over a live row array, filtering by the eq pairs at
   * await time (one query per await in the flows under test). */
  function selectQuery(rows: Array<object>) {
    const pairs: Array<[string, unknown]> = [];
    const query = {
      eq(column: string, value: string | boolean | number) {
        pairs.push([column, value]);
        return query;
      },
      order() {
        return query;
      },
      limit() {
        return query;
      },
      then(
        onFulfilled: (value: {
          data: Array<Record<string, unknown>>;
          error: null;
        }) => unknown,
        onRejected: (reason: unknown) => unknown,
      ) {
        const result = rows.filter((row) =>
          pairs.every(
            ([column, value]) =>
              (row as Record<string, unknown>)[column] === value,
          ),
        ) as Array<Record<string, unknown>>;
        pairs.length = 0;
        return Promise.resolve({ data: result, error: null }).then(
          onFulfilled,
          onRejected,
        );
      },
    };
    return query;
  }

  const from = vi.fn((table: string) => {
    if (table === "schedules") {
      return {
        insert: scheduleInsert,
        select: () => selectQuery(scheduleRows),
        update: scheduleUpdate,
      };
    }
    if (table === "task_events") {
      return {
        insert: vi.fn((row: (typeof eventRows)[number]) => {
          eventRows.push(row);
          return Promise.resolve({ error: null });
        }),
        select: () => selectQuery(eventRows),
      };
    }
    // tasks: inserts land (createTask), selects filter live (the
    // idempotence check + the read paths).
    return {
      insert: vi.fn((row: SupabaseTaskRow) => {
        taskRows.push(row);
        return Promise.resolve({ error: null });
      }),
      select: () => selectQuery(taskRows),
      update: vi.fn(() => Promise.resolve({ error: null })),
    };
  });

  const client: SupabaseDataClient = {
    auth: {
      signInWithPassword: vi.fn(),
      signOut: vi.fn(),
      getSession,
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: vi.fn() },
  };
  return {
    client,
    createClient: vi.fn(() => client),
    scheduleInsert,
    scheduleUpdate,
    scheduleRows,
    taskRows,
    eventRows,
    getSession,
  };
}

const SEASON = {
  title: "Rose deadheading",
  team: "gardening" as const,
  specialtyTags: ["roses"],
  seasonStart: "2026-03-02",
  seasonEnd: "2026-03-29",
  intervalWeeks: 1,
  weekdays: [1 as const],
};

describe("supabase schedules adapter (F-062, mocked client)", () => {
  function signedInLayer(
    session: SupabaseAuthSession | null,
    online = true,
  ) {
    const mock = mockClient({ session });
    const layer = createSupabaseData(CONFIG, {
      createClient: mock.createClient,
      connectivity: manualConnectivity(online),
    });
    return { layer, mock };
  }

  it("the PM defines a schedule: village-scoped insert row with audit fields (AC 1)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const created = await layer.schedules.createSchedule(SEASON);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(mock.scheduleInsert).toHaveBeenCalledTimes(1);
    const row = mock.scheduleInsert.mock.calls[0]?.[0] as SupabaseScheduleInsert;
    expect(row).toMatchObject({
      village_key: "default",
      title: "Rose deadheading",
      team: "gardening",
      specialty_tags: ["roses"],
      season_start: "2026-03-02",
      season_end: "2026-03-29",
      interval_weeks: 1,
      weekdays: [1],
      created_by: "pm@groundwork.test",
      retired: false,
    });
    expect(created.schedule.title).toBe("Rose deadheading");
  });

  it("lists active schedules; a retired schedule leaves the list and stays resolvable by id (AC 1, §7.17)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const created = await layer.schedules.createSchedule(SEASON);
    if (!created.ok) throw new Error("create refused a valid schedule");
    const listed = await layer.schedules.listSchedules();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.schedules).toHaveLength(1);
    await layer.schedules.retireSchedule(created.schedule.id);
    const after = await layer.schedules.listSchedules();
    if (!after.ok) throw new Error("list failed");
    expect(after.schedules).toHaveLength(0);
    const byId = await layer.schedules.getSchedule(created.schedule.id);
    expect(byId.ok).toBe(true);
    if (!byId.ok) return;
    expect(byId.schedule.retired).toBe(true);
    expect(mock.scheduleRows[0]?.retired).toBe(true);
  });

  it("non-PM writes are refused fail-closed on every method; nothing touches the tables (AC 2)", async () => {
    const { layer, mock } = signedInLayer(gardenerSession());
    expect(await layer.schedules.createSchedule(SEASON)).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(
      await layer.schedules.updateSchedule("sched", { title: "X" }),
    ).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(await layer.schedules.retireSchedule("sched")).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(
      await layer.schedules.runScheduleGeneration({
        scheduleId: "sched",
        fromDate: "2026-03-02",
        toDate: "2026-03-15",
      }),
    ).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.scheduleRows).toHaveLength(0);
  });

  it("updateSchedule writes the snake_case columns — the domain keys are not columns — and the persisted row carries the edit (AC 1)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const created = await layer.schedules.createSchedule(SEASON);
    if (!created.ok) throw new Error("create refused a valid schedule");
    const updated = await layer.schedules.updateSchedule(created.schedule.id, {
      title: "Rose feeding",
      team: null,
      specialtyTags: ["roses", "feed"],
      zoneId: "zone-1",
      seasonStart: "2026-04-06",
      seasonEnd: "2026-04-27",
      intervalWeeks: 2,
      weekdays: [2],
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const changes = mock.scheduleUpdate.mock.calls[0]?.[0] as SupabaseScheduleUpdate;
    // A camelCase spread would send unknown fields to PostgREST and write
    // none of the intended columns (PGRST204 class) — every key below is a
    // real snake_case column, and no camelCase key rides along.
    expect(changes).toMatchObject({
      title: "Rose feeding",
      team: null,
      specialty_tags: ["roses", "feed"],
      zone_id: "zone-1",
      season_start: "2026-04-06",
      season_end: "2026-04-27",
      interval_weeks: 2,
      weekdays: [2],
      edited_by: "pm@groundwork.test",
    });
    expect(
      Object.keys(changes).filter((key) => /[A-Z]/.test(key)),
    ).toEqual([]);
    // The persisted row reflects the edit (not just the response body).
    expect(mock.scheduleRows[0]).toMatchObject({
      title: "Rose feeding",
      team: null,
      specialty_tags: ["roses", "feed"],
      zone_id: "zone-1",
      season_start: "2026-04-06",
      season_end: "2026-04-27",
      interval_weeks: 2,
      weekdays: [2],
    });
    expect(updated.schedule.team).toBeUndefined();
    expect(updated.schedule.specialtyTags).toEqual(["roses", "feed"]);
    expect(updated.schedule.zoneId).toBe("zone-1");
    expect(updated.schedule.seasonStart).toBe("2026-04-06");
  });

  it("offline: schedule CRUD + generation refuse `unavailable` up front, no request attempted (AC 5)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), false);
    expect(await layer.schedules.createSchedule(SEASON)).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await layer.schedules.listSchedules()).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await layer.schedules.getSchedule("sched")).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(
      await layer.schedules.updateSchedule("sched", { title: "X" }),
    ).toMatchObject({ ok: false, reason: "unavailable" });
    expect(await layer.schedules.retireSchedule("sched")).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(
      await layer.schedules.runScheduleGeneration({
        scheduleId: "sched",
        fromDate: "2026-03-02",
        toDate: "2026-03-15",
      }),
    ).toMatchObject({ ok: false, reason: "unavailable" });
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.taskRows).toHaveLength(0);
  });

  it("generation materializes ordinary tasks with provenance through createTask, visible on the task read paths, with a created provenance event (AC 4)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const created = await layer.schedules.createSchedule(SEASON);
    if (!created.ok) throw new Error("create refused a valid schedule");
    const run = await layer.schedules.runScheduleGeneration({
      scheduleId: created.schedule.id,
      fromDate: "2026-03-02",
      toDate: "2026-03-15",
    });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.generated.map((task) => task.scheduledFor)).toEqual([
      "2026-03-02",
      "2026-03-09",
    ]);
    // The generated rows carry provenance + routing tags (the schedules
    // slice is the only provenance writer).
    const rows = mock.taskRows.filter((row) => row.schedule_id === created.schedule.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      team: "gardening",
      specialty_tags: ["roses"],
      schedule_id: created.schedule.id,
      generation_run_id: run.runId,
      scheduled_for: "2026-03-02",
      owner_id: null,
    });
    // The append-only created event records the provenance (§7.4).
    const createdEvents = mock.eventRows.filter(
      (row) => row.type === "created",
    );
    expect(createdEvents).toHaveLength(2);
    expect(createdEvents[0]?.payload).toMatchObject({
      scheduleId: created.schedule.id,
      generationRunId: run.runId,
      scheduledFor: "2026-03-02",
    });
    // The existing task read paths show the generated tasks.
    const recent = await layer.tasks.listRecentTasks(10);
    expect(recent.ok).toBe(true);
    if (!recent.ok) return;
    expect(
      recent.tasks.filter((task) => task.scheduleId === created.schedule.id),
    ).toHaveLength(2);
  });

  it("re-running the same run id skips the materialized occurrences (AC 3 idempotence)", async () => {
    const { layer } = signedInLayer(pmSession());
    const created = await layer.schedules.createSchedule(SEASON);
    if (!created.ok) throw new Error("create refused a valid schedule");
    const input = {
      scheduleId: created.schedule.id,
      fromDate: "2026-03-02",
      toDate: "2026-03-15",
    };
    const first = await layer.schedules.runScheduleGeneration(input);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const rerun = await layer.schedules.runScheduleGeneration({
      ...input,
      runId: first.runId,
    });
    expect(rerun).toMatchObject({ ok: true, runId: first.runId, skipped: 2 });
    if (!rerun.ok) return;
    expect(rerun.generated).toHaveLength(0);
    const fresh = await layer.schedules.runScheduleGeneration(input);
    if (!fresh.ok) throw new Error("fresh run failed");
    expect(fresh.generated).toHaveLength(2);
    expect(fresh.runId).not.toBe(first.runId);
  });

  it("generation refuses a retired schedule (§7.17: retired means out of service)", async () => {
    const { layer } = signedInLayer(pmSession());
    const created = await layer.schedules.createSchedule(SEASON);
    if (!created.ok) throw new Error("create refused a valid schedule");
    await layer.schedules.retireSchedule(created.schedule.id);
    const run = await layer.schedules.runScheduleGeneration({
      scheduleId: created.schedule.id,
      fromDate: "2026-03-02",
      toDate: "2026-03-15",
    });
    expect(run).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "The schedule is retired",
    });
  });

  it("a lawn member's write attempts are refused on every method; nothing touches the tables (AC 2, both member roles — F-066 probe)", async () => {
    // Same gap as the stub side: the shipped gating test only ever signed in
    // the gardening role. Lawn must refuse identically on all four schedule
    // write surfaces, with no table touched (F-066 checklist item 4).
    const { layer, mock } = signedInLayer(lawnSession());
    expect(await layer.schedules.createSchedule(SEASON)).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(
      await layer.schedules.updateSchedule("sched", { title: "X" }),
    ).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(await layer.schedules.retireSchedule("sched")).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(
      await layer.schedules.runScheduleGeneration({
        scheduleId: "sched",
        fromDate: "2026-03-02",
        toDate: "2026-03-15",
      }),
    ).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.scheduleRows).toHaveLength(0);
  });
});
