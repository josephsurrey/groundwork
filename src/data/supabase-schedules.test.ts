import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseAuthSession,
  SupabaseScheduleInsert,
  SupabaseScheduleRow,
  SupabaseScheduleUpdate,
  SupabaseTaskRow,
} from "./supabase-client";import type { SupabaseDataClient } from "./supabase";
import { createSupabaseData } from "./supabase";
import { createSupabaseSchedules } from "./supabase-schedules";
import type { GroundworkConnectivity, GroundworkCreateTaskResult, GroundworkNewTask, GroundworkTask, GroundworkUser } from "./types";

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

// F-071 (PROP-54): adversarial error/exception paths of the schedules
// adapter — the branches the mocked-layer fixtures above never touch, every
// one of them a failure path: signed-out gates, DB-error refusals
// (`unavailable` with the server's message), non-Error exceptions (the
// instanceof fallback arm), not-found reads, failed writes, refused input,
// provenance stamping, the rowToSchedule null-hardening (?? chains and
// dropped invalid fields), and generation's mid-run createTask abort. The
// stub client is a from()-only slice cast at the boundary like mockClient
// above; each test fixes its outcomes so every branch is hit
// deterministically. The adapter is built directly via
// createSupabaseSchedules (not createSupabaseData) so currentUser and
// createTask are injectable failure points.

type StubSelect = {
  /** The fake rows payload (schedule/task row literals — `object` keeps the
   * row interfaces assignable without casts). */
  data: Array<object> | null;
  error: { message: string } | null;
};

type StubTable = {
  /** A fixed outcome, or a per-query factory (which may THROW — the await
   * rejects with whatever it threw, Error or not, driving the adapter's
   * instanceof fallback arm). */
  select?: StubSelect | (() => StubSelect);
  insert?: { error: { message: string } | null };
  update?: { error: { message: string } | null };
};

function stubSchedulesClient(
  tables: Record<string, StubTable> = {},
) {
  const updates: Array<{ table: string; changes: Record<string, unknown> }> = [];
  const from = (table: string) => {
    const spec = tables[table] ?? {};
    const thenable = (outcome: () => StubSelect) => {
      const query = {
        eq: () => query,
        order: () => query,
        limit: () => query,
        then(
          onFulfilled: (value: StubSelect) => unknown,
          onRejected: (reason: unknown) => unknown,
        ) {
          return Promise.resolve(outcome()).then(onFulfilled, onRejected);
        },
      };
      return query;
    };
    return {
      select: () =>
        thenable(() => {
          const outcome =
            typeof spec.select === "function" ? spec.select() : spec.select;
          return outcome ?? { data: [], error: null };
        }),
      insert: () => Promise.resolve({ error: spec.insert?.error ?? null }),
      update: (changes: Record<string, unknown>) => {
        updates.push({ table, changes });
        const query = {
          eq: () => query,
          then(
            onFulfilled: (value: { error: { message: string } | null }) => unknown,
            onRejected: (reason: unknown) => unknown,
          ) {
            return Promise.resolve({ error: spec.update?.error ?? null }).then(
              onFulfilled,
              onRejected,
            );
          },
        };
        return query;
      },
    };
  };
  const client = { from } as unknown as SupabaseDataClient;
  return { client, updates };
}

function pmUser(): GroundworkUser {
  return {
    email: "pm@groundwork.test",
    displayName: "Pat Manager",
    role: "property-manager",
    enabled: true,
  };
}

function stubSchedules(
  client: SupabaseDataClient,
  options: {
    user?: GroundworkUser | null;
    online?: boolean;
    createTask?: (
      input: GroundworkNewTask,
    ) => Promise<GroundworkCreateTaskResult>;
  } = {},
) {
  return createSupabaseSchedules({
    client,
    connectivity: manualConnectivity(options.online ?? true),
    currentUser: () =>
      Promise.resolve(options.user === undefined ? pmUser() : options.user),
    createTask:
      options.createTask ??
      ((input: GroundworkNewTask) =>
        Promise.resolve({
          ok: true,
          task: {
            id: `task-${input.scheduledFor}`,
            scheduledFor: input.scheduledFor,
          } as GroundworkTask,
        })),
  });
}

/** A full, well-formed stored row — the exists-paths' fixture. */
const STORED_ROW: SupabaseScheduleRow = {
  id: "sched-1",
  village_key: "default",
  title: "Rose deadheading",
  team: "gardening",
  specialty_tags: ["roses"],
  zone_id: "zone-1",
  season_start: "2026-03-02",
  season_end: "2026-03-29",
  interval_weeks: 1,
  weekdays: [1],
  created_by: "pm@groundwork.test",
  created_at: "2026-03-01T09:00:00.000Z",
  edited_by: null,
  edited_at: null,
  origin_proposal_id: null,
  retired: false,
};

/** A minimal, fully-null tasks-table row (rowToTask tolerates nulls). */
function taskRow(overrides: Partial<SupabaseTaskRow>): SupabaseTaskRow {
  return {
    id: "t-1",
    village_key: "default",
    description: "Rose deadheading",
    photo_refs: null,
    location_source: null,
    location_lat: null,
    location_lon: null,
    location_accuracy_m: null,
    location_note: null,
    status: null,
    team: null,
    specialty_tags: null,
    owner_id: null,
    zone_id: null,
    schedule_id: null,
    generation_run_id: null,
    scheduled_for: null,
    resident_unit: null,
    resident_lumin_ref: null,
    resident_requester_name: null,
    created_by: null,
    created_at: null,
    ...overrides,
  };
}

describe("supabase schedules adapter error paths (F-071, PROP-54)", () => {
  const GENERATION = {
    scheduleId: "sched-1",
    fromDate: "2026-03-02",
    toDate: "2026-03-15",
  };

  it("signed-out sessions are refused on every method, nothing queried or written", async () => {
    const { client } = stubSchedulesClient();
    const schedules = stubSchedules(client, { user: null });
    expect(await schedules.listSchedules()).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see schedules",
    });
    expect(await schedules.getSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see schedules",
    });
    expect(await schedules.createSchedule(SEASON)).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to define schedules",
    });
    expect(
      await schedules.updateSchedule("sched-1", { title: "X" }),
    ).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to edit schedules",
    });
    expect(await schedules.retireSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to manage schedules",
    });
    expect(await schedules.runScheduleGeneration(GENERATION)).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to run generation",
    });
  });

  it("a DB select error surfaces as `unavailable` carrying the server's message on every read path", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: null, error: { message: "rls denied" } } },
    });
    const schedules = stubSchedules(client);
    expect(await schedules.listSchedules()).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not load schedules: rls denied",
    });
    expect(await schedules.getSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not read the schedule: rls denied",
    });
    expect(
      await schedules.updateSchedule("sched-1", { title: "X" }),
    ).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not read the schedule: rls denied",
    });
    expect(await schedules.retireSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not read the schedule: rls denied",
    });
    expect(await schedules.runScheduleGeneration(GENERATION)).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not read the schedule: rls denied",
    });
  });

  it("a non-Error exception maps to the fallback message, not a crash (instanceof false arm)", async () => {
    const { client } = stubSchedulesClient({
      schedules: {
        select: (() => {
          throw "postgrest socket dropped";
        }) as () => StubSelect,
      },
    });
    const schedules = stubSchedules(client);
    expect(await schedules.getSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not load the schedule",
    });
    expect(
      await schedules.updateSchedule("sched-1", { title: "X" }),
    ).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not load the schedule",
    });
    expect(await schedules.runScheduleGeneration(GENERATION)).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not load the schedule",
    });
  });

  it("a non-Error exception from the materialized-occurrence check uses its own fallback (explicit runId)", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [STORED_ROW], error: null } },
      tasks: {
        select: (() => {
          throw "socket reset";
        }) as () => StubSelect,
      },
    });
    const schedules = stubSchedules(client);
    expect(
      await schedules.runScheduleGeneration({ ...GENERATION, runId: "run-1" }),
    ).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not check the generation run",
    });
  });

  it("an Error from the materialized-occurrence check surfaces the server's message", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [STORED_ROW], error: null } },
      tasks: { select: { data: null, error: { message: "rls denied" } } },
    });
    const schedules = stubSchedules(client);
    expect(
      await schedules.runScheduleGeneration({ ...GENERATION, runId: "run-1" }),
    ).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not check the generation run: rls denied",
    });
  });

  it("an unknown id is not-found on every id-read path (empty select, never a crash)", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [], error: null } },
    });
    const schedules = stubSchedules(client);
    expect(await schedules.getSchedule("nope")).toMatchObject({
      ok: false,
      reason: "not-found",
      message: "No schedule found for this id",
    });
    expect(await schedules.updateSchedule("nope", { title: "X" })).toMatchObject({
      ok: false,
      reason: "not-found",
    });
    expect(await schedules.retireSchedule("nope")).toMatchObject({
      ok: false,
      reason: "not-found",
    });
    expect(await schedules.runScheduleGeneration(GENERATION)).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("a null (not just empty) data payload behaves as an empty list / not-found", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: null, error: null } },
    });
    const schedules = stubSchedules(client);
    const listed = await schedules.listSchedules();
    expect(listed).toMatchObject({ ok: true });
    if (listed.ok) expect(listed.schedules).toEqual([]);
    expect(await schedules.getSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("refused input never reaches the tables (invalid-input before any query)", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [STORED_ROW], error: null } },
    });
    const schedules = stubSchedules(client);
    expect(await schedules.createSchedule({ ...SEASON, title: "  " })).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Name the schedule",
    });
    expect(
      await schedules.updateSchedule("sched-1", { title: "  " }),
    ).toMatchObject({ ok: false, reason: "invalid-input" });
    expect(
      await schedules.runScheduleGeneration({ ...GENERATION, scheduleId: " " }),
    ).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Choose a schedule",
    });
  });

  it("a failed insert surfaces unavailable; a provenance options.proposalId is stamped, its absence is null", async () => {
    const failing = stubSchedulesClient({
      schedules: { insert: { error: { message: "duplicate key" } } },
    });
    expect(
      await stubSchedules(failing.client).createSchedule(SEASON),
    ).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the schedule: duplicate key",
    });

    const happy = stubSchedulesClient({
      schedules: { insert: { error: null } },
    });
    const schedules = stubSchedules(happy.client);
    const approved = await schedules.createSchedule(SEASON, {
      proposalId: "PROP-15",
    });
    expect(approved).toMatchObject({ ok: true });
    if (approved.ok) {
      expect(approved.schedule.originProposalId).toBe("PROP-15");
    }
    const direct = await schedules.createSchedule(SEASON);
    expect(direct).toMatchObject({ ok: true });
    if (direct.ok) expect(direct.schedule.originProposalId).toBeUndefined();
  });

  it("updateSchedule: a minimal edit writes only the edited columns and keeps prior provenance; a proposalId restamps it; a failed write is unavailable", async () => {
    const row = { ...STORED_ROW, origin_proposal_id: "PROP-15" };
    const { client, updates } = stubSchedulesClient({
      schedules: {
        select: { data: [row], error: null },
        update: { error: null },
      },
    });
    const schedules = stubSchedules(client);
    const updated = await schedules.updateSchedule("sched-1", {
      title: "Rose feeding",
    });
    expect(updated).toMatchObject({ ok: true });
    if (updated.ok) {
      // Prior provenance survives a direct edit (correct-forward: absent
      // fields are not written, so the stored stamp stays).
      expect(updated.schedule.originProposalId).toBe("PROP-15");
    }
    expect(updates).toHaveLength(1);
    expect(updates[0]!.table).toBe("schedules");
    expect(Object.keys(updates[0]!.changes).sort()).toEqual([
      "edited_at",
      "edited_by",
      "title",
    ]);

    const restamped = await schedules.updateSchedule(
      "sched-1",
      { title: "Rose feeding" },
      { proposalId: "PROP-20" },
    );
    expect(restamped).toMatchObject({ ok: true });
    if (restamped.ok) expect(restamped.schedule.originProposalId).toBe("PROP-20");
    expect(updates[1]!.changes.origin_proposal_id).toBe("PROP-20");

    const failing = stubSchedulesClient({
      schedules: {
        select: { data: [row], error: null },
        update: { error: { message: "row locked" } },
      },
    });
    expect(
      await stubSchedules(failing.client).updateSchedule("sched-1", {
        title: "X",
      }),
    ).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the schedule: row locked",
    });
  });

  it("retireSchedule: a failed write surfaces unavailable (the row keeps its unretired state)", async () => {
    const { client, updates } = stubSchedulesClient({
      schedules: {
        select: { data: [STORED_ROW], error: null },
        update: { error: { message: "row locked" } },
      },
    });
    expect(await stubSchedules(client).retireSchedule("sched-1")).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the schedule: row locked",
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.changes.retired).toBe(true);
  });

  it("rowToSchedule null-hardening: null columns fall back, invalid weekdays/teams/tags/zone are dropped", async () => {
    const degenerate: SupabaseScheduleRow = {
      ...STORED_ROW,
      title: null,
      team: null,
      specialty_tags: null,
      zone_id: null,
      season_start: null,
      season_end: null,
      interval_weeks: null,
      weekdays: [0, 8, 2.5, 2, 7],
      created_by: null,
      created_at: null,
      edited_by: null,
      edited_at: null,
      origin_proposal_id: null,
      retired: null,
    };
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [degenerate], error: null } },
    });
    const schedules = stubSchedules(client);
    const got = await schedules.getSchedule("sched-1");
    expect(got).toMatchObject({ ok: true });
    if (!got.ok) return;
    expect(got.schedule).toEqual({
      id: "sched-1",
      villageKey: "default",
      title: "",
      seasonStart: "",
      seasonEnd: "",
      intervalWeeks: 1,
      weekdays: [2, 7],
      createdBy: "",
      createdAt: "",
      retired: false,
    });
    expect("team" in got.schedule).toBe(false);
    expect("specialtyTags" in got.schedule).toBe(false);
    expect("zoneId" in got.schedule).toBe(false);
    expect("editedBy" in got.schedule).toBe(false);
    expect("editedAt" in got.schedule).toBe(false);
    expect("originProposalId" in got.schedule).toBe(false);
  });

  it("rowToSchedule drops empty-string zones/tags and KEYS PRESENT AS undefined (the !== undefined arms), keeps a known team", async () => {
    const halfMissing = {
      ...STORED_ROW,
      zone_id: "",
      specialty_tags: [],
      weekdays: [3],
      edited_by: undefined,
      edited_at: undefined,
      origin_proposal_id: undefined,
    } as unknown as SupabaseScheduleRow;
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [halfMissing], error: null } },
    });
    const got = await stubSchedules(client).getSchedule("sched-1");
    expect(got).toMatchObject({ ok: true });
    if (!got.ok) return;
    expect(got.schedule.weekdays).toEqual([3]);
    expect(got.schedule.team).toBe("gardening");
    expect("specialtyTags" in got.schedule).toBe(false);
    expect("zoneId" in got.schedule).toBe(false);
    expect("editedBy" in got.schedule).toBe(false);
    expect("editedAt" in got.schedule).toBe(false);
    expect("originProposalId" in got.schedule).toBe(false);
  });

  it("generation aborts at the first failed createTask; occurrences already created stay (append-only)", async () => {
    const inputs: GroundworkNewTask[] = [];
    let failOnCall = 1;
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [STORED_ROW], error: null } },
    });
    const schedules = stubSchedules(client, {
      createTask: (input) => {
        inputs.push(input);
        if (inputs.length >= failOnCall) {
          return Promise.resolve({
            ok: false,
            reason: "unavailable",
            message: "write refused",
          });
        }
        return Promise.resolve({
          ok: true,
          task: {
            id: `task-${input.scheduledFor}`,
            scheduledFor: input.scheduledFor,
          } as GroundworkTask,
        });
      },
    });
    const firstFails = await schedules.runScheduleGeneration(GENERATION);
    expect(firstFails).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "write refused",
    });
    expect(inputs).toHaveLength(1);

    failOnCall = 2;
    inputs.length = 0;
    const secondFails = await schedules.runScheduleGeneration(GENERATION);
    expect(secondFails).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "write refused",
    });
    expect(inputs).toHaveLength(2);
    expect(inputs[0]!.scheduledFor).toBe("2026-03-02");
    expect(inputs[1]!.scheduledFor).toBe("2026-03-09");
  });

  it("generation spreads team/specialtyTags/zoneId onto created tasks ONLY when the schedule carries them", async () => {
    const bare: SupabaseScheduleRow = {
      ...STORED_ROW,
      team: null,
      specialty_tags: null,
      zone_id: null,
    };
    const inputs: GroundworkNewTask[] = [];
    const build = (row: SupabaseScheduleRow) => {
      const { client } = stubSchedulesClient({
        schedules: { select: { data: [row], error: null } },
      });
      return stubSchedules(client, {
        createTask: (input) => {
          inputs.push(input);
          return Promise.resolve({
            ok: true,
            task: {
              id: `task-${input.scheduledFor}`,
              scheduledFor: input.scheduledFor,
            } as GroundworkTask,
          });
        },
      });
    };
    await build(bare).runScheduleGeneration(GENERATION);
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect("team" in input).toBe(false);
      expect("specialtyTags" in input).toBe(false);
      expect("zoneId" in input).toBe(false);
      expect(input.scheduleId).toBe("sched-1");
      expect(typeof input.generationRunId).toBe("string");
    }

    inputs.length = 0;
    await build(STORED_ROW).runScheduleGeneration(GENERATION);
    expect(inputs).toHaveLength(2);
    for (const input of inputs) {
      expect(input.team).toBe("gardening");
      expect(input.specialtyTags).toEqual(["roses"]);
      expect(input.zoneId).toBe("zone-1");
    }
  });

  it("an explicit runId consults the tasks table: materialized occurrences are skipped, null-scheduled rows are not", async () => {
    const { client } = stubSchedulesClient({
      schedules: { select: { data: [STORED_ROW], error: null } },
      tasks: {
        select: {
          data: [
            taskRow({
              schedule_id: "sched-1",
              generation_run_id: "run-1",
              scheduled_for: "2026-03-02",
            }),
            taskRow({ schedule_id: "sched-1", generation_run_id: "run-1" }),
          ],
          error: null,
        },
      },
    });
    const schedules = stubSchedules(client);
    const run = await schedules.runScheduleGeneration({
      ...GENERATION,
      runId: "run-1",
    });
    expect(run).toMatchObject({ ok: true, runId: "run-1", skipped: 1 });
    if (!run.ok) return;
    expect(run.generated.map((task) => task.scheduledFor)).toEqual([
      "2026-03-09",
    ]);
  });
});
