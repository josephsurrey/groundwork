import { beforeEach, describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import type { GroundworkNewSchedule } from "./schedule-types";
import { createStubSchedules } from "./stub-schedules";
import type {
  GroundworkConnectivity,
  GroundworkNewTask,
  GroundworkTask,
} from "./types";

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** Deterministic manual connectivity (schedules stay online-managed). */
function manualConnectivity(
  online: boolean,
): GroundworkConnectivity & { setOnline(online: boolean): void } {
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

/** 2026-03-02 is a Monday; the season holds the Mondays 03-02…03-23. */
const SEASON: GroundworkNewSchedule = {
  title: "Rose deadheading",
  team: "gardening",
  specialtyTags: ["roses"],
  seasonStart: "2026-03-02",
  seasonEnd: "2026-03-29",
  intervalWeeks: 1,
  weekdays: [1],
};

const PM = "pm@groundwork.test";
const GARDENER = "gardener@groundwork.test";
const LAWN = "lawn@groundwork.test";

describe("stub schedules (F-062, spec AC 1/2/3/4/5)", () => {
  let storage: StubStorage;

  beforeEach(() => {
    storage = fakeStorage();
  });

  async function layerWith(online = true) {
    return createStubData({
      storage,
      now: () => "2026-12-05T09:00:00.000Z",
      connectivity: manualConnectivity(online),
    });
  }

  async function signInAs(
    layer: Awaited<ReturnType<typeof layerWith>>,
    email: string,
  ) {
    const signedIn = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedIn.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  async function createdScheduleId(
    layer: Awaited<ReturnType<typeof layerWith>>,
    input: GroundworkNewSchedule = SEASON,
  ) {
    const created = await layer.schedules.createSchedule(input);
    if (!created.ok) throw new Error("createSchedule refused a valid schedule");
    return created.schedule.id;
  }

  it("the PM defines a schedule: village key stamped, audit fields set (AC 1)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const created = await layer.schedules.createSchedule(SEASON);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.schedule).toMatchObject({
      villageKey: "default",
      title: "Rose deadheading",
      team: "gardening",
      specialtyTags: ["roses"],
      seasonStart: "2026-03-02",
      seasonEnd: "2026-03-29",
      intervalWeeks: 1,
      weekdays: [1],
      createdBy: PM,
      retired: false,
    });
    expect(created.schedule.createdAt).toBe("2026-12-05T09:00:00.000Z");
  });

  it("lists active schedules title-ordered; retirement drops it from the list but the id stays resolvable (AC 1, §7.17)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    await layer.schedules.createSchedule({ ...SEASON, title: "Second" });
    const firstId = await createdScheduleId(layer);
    const listed = await layer.schedules.listSchedules();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.schedules.map((schedule) => schedule.title)).toEqual([
      "Rose deadheading",
      "Second",
    ]);
    const retired = await layer.schedules.retireSchedule(firstId);
    expect(retired.ok).toBe(true);
    const after = await layer.schedules.listSchedules();
    if (!after.ok) throw new Error("list failed");
    expect(after.schedules.map((schedule) => schedule.title)).toEqual([
      "Second",
    ]);
    const byId = await layer.schedules.getSchedule(firstId);
    expect(byId.ok).toBe(true);
    if (!byId.ok) return;
    expect(byId.schedule.retired).toBe(true);
  });

  it("updateSchedule corrects fields forward; null clears team/zoneId (AC 1, F-048 precedent)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const id = await createdScheduleId(layer);
    const updated = await layer.schedules.updateSchedule(id, {
      title: "Rose feeding",
      team: null,
      zoneId: null,
      intervalWeeks: 2,
      weekdays: [3, 5],
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.schedule).toMatchObject({
      title: "Rose feeding",
      intervalWeeks: 2,
      weekdays: [3, 5],
      editedBy: PM,
    });
    expect(updated.schedule.team).toBeUndefined();
    expect(updated.schedule.zoneId).toBeUndefined();
  });

  it("non-PM writes are refused fail-closed on every method (AC 2)", async () => {
    const layer = await signInAs(await layerWith(), GARDENER);
    const refused = await layer.schedules.createSchedule(SEASON);
    expect(refused).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    const id = "schedule-0001";
    expect(
      await layer.schedules.updateSchedule(id, { title: "X" }),
    ).toMatchObject({ reason: "unauthorized" });
    expect(await layer.schedules.retireSchedule(id)).toMatchObject({
      reason: "unauthorized",
    });
    expect(
      await layer.schedules.runScheduleGeneration({
        scheduleId: id,
        fromDate: "2026-03-02",
        toDate: "2026-03-15",
      }),
    ).toMatchObject({ reason: "unauthorized" });
  });

  it("offline: schedule CRUD + generation refuse `unavailable` deterministically (AC 5)", async () => {
    const layer = await signInAs(await layerWith(false), PM);
    const offlineCreate = await layer.schedules.createSchedule(SEASON);
    expect(offlineCreate).toMatchObject({ ok: false, reason: "unavailable" });
    const offlineList = await layer.schedules.listSchedules();
    expect(offlineList).toMatchObject({ ok: false, reason: "unavailable" });
    const offlineGet = await layer.schedules.getSchedule("schedule-0001");
    expect(offlineGet).toMatchObject({ ok: false, reason: "unavailable" });
    const offlineUpdate = await layer.schedules.updateSchedule("schedule-0001", {
      title: "X",
    });
    expect(offlineUpdate).toMatchObject({ ok: false, reason: "unavailable" });
    const offlineRetire = await layer.schedules.retireSchedule("schedule-0001");
    expect(offlineRetire).toMatchObject({ ok: false, reason: "unavailable" });
    const offlineGeneration = await layer.schedules.runScheduleGeneration({
      scheduleId: "schedule-0001",
      fromDate: "2026-03-02",
      toDate: "2026-03-15",
    });
    expect(offlineGeneration).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
  });

  it("generation materializes ordinary tasks with provenance through the task read paths + a created provenance event (AC 4)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const id = await createdScheduleId(layer);
    const run = await layer.schedules.runScheduleGeneration({
      scheduleId: id,
      fromDate: "2026-03-02",
      toDate: "2026-03-15",
    });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.generated.map((task) => task.scheduledFor)).toEqual([
      "2026-03-02",
      "2026-03-09",
    ]);
    for (const task of run.generated) {
      expect(task).toMatchObject({
        description: "Rose deadheading",
        team: "gardening",
        specialtyTags: ["roses"],
        scheduleId: id,
        generationRunId: run.runId,
        status: "new",
      });
    }
    // The existing task read paths show the generated tasks (ordinary
    // tasks, §8) with their provenance present.
    const recent = await layer.tasks.listRecentTasks(10);
    expect(recent.ok).toBe(true);
    if (!recent.ok) return;
    const generated = recent.tasks.filter((task) => task.scheduleId === id);
    expect(generated).toHaveLength(2);
    // §7.4: the append-only history records the provenance in the created
    // event's payload.
    const events = await layer.tasks.listTaskEvents(
      run.generated[0]?.id ?? "",
    );
    expect(events.ok).toBe(true);
    if (!events.ok) return;
    const created = events.events.find((event) => event.type === "created");
    expect(created?.payload).toMatchObject({
      scheduleId: id,
      generationRunId: run.runId,
      scheduledFor: "2026-03-02",
    });
  });

  it("re-running the same run id skips materialized occurrences; a fresh run id generates again (AC 3 idempotence)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const id = await createdScheduleId(layer);
    const input = {
      scheduleId: id,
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
    // Four ordinary tasks now exist, none duplicated per run id.
    const recent = await layer.tasks.listRecentTasks(10);
    if (!recent.ok) throw new Error("list failed");
    expect(recent.tasks.filter((task) => task.scheduleId === id)).toHaveLength(
      4,
    );
  });

  it("a first run's mid-loop createTask failure persists progress; the re-run skips the succeeded occurrences (AC 3 idempotence, error path)", async () => {
    // The full stub's createTask cannot fail on valid input, so the
    // error-path pin drives the slice directly with an injectable
    // createTask (same deps the full stub wires).
    const calls: GroundworkNewTask[] = [];
    const slice = createStubSchedules({
      currentUser: () => ({
        email: PM,
        displayName: "Pat Manager",
        role: "property-manager",
        enabled: true,
      }),
      now: () => "2026-12-05T09:00:00.000Z",
      connectivity: manualConnectivity(true),
      async createTask(input) {
        calls.push(input);
        // Fail the second occurrence of the first run (after one success).
        if (calls.length === 2) {
          return {
            ok: false as const,
            reason: "unavailable" as const,
            message: "The task service is unavailable",
          };
        }
        return {
          ok: true as const,
          task: {
            id: `task-${calls.length}`,
            scheduledFor: input.scheduledFor,
          } as unknown as GroundworkTask,
        };
      },
    });
    const created = await slice.createSchedule(SEASON);
    if (!created.ok) throw new Error("createSchedule refused a valid schedule");
    const input = {
      scheduleId: created.schedule.id,
      fromDate: "2026-03-02",
      toDate: "2026-03-23",
    };
    const first = await slice.runScheduleGeneration({
      ...input,
      runId: "run-fixed",
    });
    expect(first).toMatchObject({ ok: false, reason: "unavailable" });
    expect(calls).toHaveLength(2);
    // The re-run on the SAME run id must skip 03-02 (materialized in the
    // failed run) — without the error-path registry write it would
    // duplicate 03-02 and generate four instead of the remaining three.
    const rerun = await slice.runScheduleGeneration({
      ...input,
      runId: "run-fixed",
    });
    expect(rerun).toMatchObject({
      ok: true,
      runId: "run-fixed",
      skipped: 1,
    });
    if (!rerun.ok) return;
    expect(rerun.generated.map((task) => task.scheduledFor)).toEqual([
      "2026-03-09",
      "2026-03-16",
      "2026-03-23",
    ]);
    expect(
      calls.filter((task) => task.scheduledFor === "2026-03-02"),
    ).toHaveLength(1);
  });

  it("generation clips to the season window and honours the interval (AC 3 window bounds)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const id = await createdScheduleId(layer, { ...SEASON, intervalWeeks: 2 });
    const run = await layer.schedules.runScheduleGeneration({
      scheduleId: id,
      fromDate: "2026-03-01",
      toDate: "2026-03-23",
    });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    // Fortnightly Mondays from the season start; 03-01 clips to 03-02 and
    // the window stops before the season's own end.
    expect(run.generated.map((task) => task.scheduledFor)).toEqual([
      "2026-03-02",
      "2026-03-16",
    ]);
  });

  it("generation refuses a retired schedule (§7.17: retired means out of service)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const id = await createdScheduleId(layer);
    await layer.schedules.retireSchedule(id);
    const run = await layer.schedules.runScheduleGeneration({
      scheduleId: id,
      fromDate: "2026-03-02",
      toDate: "2026-03-15",
    });
    expect(run).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "The schedule is retired",
    });
  });

  it("a lawn member's write attempts are refused on every method too (AC 2, both member roles — F-066 probe)", async () => {
    // The shipped gating tests only ever exercised the gardening role; the
    // F-066 checklist demands fail-closed evidence for BOTH non-PM roles on
    // every M6 write surface. The gate is role-string equality with
    // "property-manager" (stub-schedules.ts), so lawn must refuse exactly
    // the same way — asserted here rather than assumed.
    const layer = await signInAs(await layerWith(), LAWN);
    expect(await layer.schedules.createSchedule(SEASON)).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(
      await layer.schedules.updateSchedule("schedule-0001", { title: "X" }),
    ).toMatchObject({ reason: "unauthorized" });
    expect(await layer.schedules.retireSchedule("schedule-0001")).toMatchObject(
      { reason: "unauthorized" },
    );
    expect(
      await layer.schedules.runScheduleGeneration({
        scheduleId: "schedule-0001",
        fromDate: "2026-03-02",
        toDate: "2026-03-15",
      }),
    ).toMatchObject({ reason: "unauthorized" });
  });
});
