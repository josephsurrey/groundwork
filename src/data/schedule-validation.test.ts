import { describe, expect, it } from "vitest";
import {
  validateNewSchedule,
  validateScheduleGeneration,
  validateScheduleUpdate,
} from "./schedule-validation";
import type { GroundworkNewSchedule } from "./schedule-types";

// gv-tester suite (F-062, 2026-12-05). Pins the schedule input-validation
// contract the spec's AC 1/2 write path leans on (the zone-validation
// precedent): create/update/generation refusals with their exact copy,
// normalization (trim, copies, null-clears), and boundary values
// (200-char title, 50-char/10-count tags, 1-52 interval weeks). All
// assertions are on returned values (text-only working agreement).

/** Narrows a validation result to its refusal message (fails when ok). */
function refusal(result: { ok: false; message: string } | { ok: true }): string {
  if (result.ok) throw new Error("expected refusal");
  return result.message;
}

function newSchedule(overrides: Partial<GroundworkNewSchedule> = {}): GroundworkNewSchedule {
  return {
    title: "Rose deadheading",
    seasonStart: "2026-01-05",
    seasonEnd: "2026-03-29",
    intervalWeeks: 2,
    weekdays: [1],
    ...overrides,
  };
}

const CURRENT = { seasonStart: "2026-01-05", seasonEnd: "2026-03-29" };

describe("validateNewSchedule: happy path + normalization", () => {
  it("accepts a valid schedule and trims the title and tags", () => {
    const result = validateNewSchedule(
      newSchedule({ title: "  Rose deadheading  ", specialtyTags: ["  roses ", "", "pruning"], team: "gardening", zoneId: "  zone-1  " }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value).toEqual({
      title: "Rose deadheading",
      team: "gardening",
      specialtyTags: ["roses", "pruning"],
      zoneId: "zone-1",
      seasonStart: "2026-01-05",
      seasonEnd: "2026-03-29",
      intervalWeeks: 2,
      weekdays: [1],
    });
  });

  it("leaves team/zoneId absent when not given and copies the weekdays array", () => {
    const input = newSchedule({ weekdays: [1, 3] });
    const result = validateNewSchedule(input);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.team).toBeUndefined();
    expect(result.value.zoneId).toBeUndefined();
    expect(result.value.weekdays).toEqual([1, 3]);
    expect(result.value.weekdays).not.toBe(input.weekdays); // copy isolation
  });
});

describe("validateNewSchedule: refusals", () => {
  it("refuses a blank, whitespace, or overlong title with the pinned copy", () => {
    expect(refusal(validateNewSchedule(newSchedule({ title: "" })))).toBe("Name the schedule");
    expect(refusal(validateNewSchedule(newSchedule({ title: "   " })))).toBe("Name the schedule");
    expect(refusal(validateNewSchedule(newSchedule({ title: "x".repeat(201) })))).toBe(
      "Keep the schedule name within 200 characters",
    );
  });

  it("accepts a title of exactly 200 characters", () => {
    expect(validateNewSchedule(newSchedule({ title: "x".repeat(200) })).ok).toBe(true);
  });

  it("refuses an invalid, null, or empty team", () => {
    expect(refusal(validateNewSchedule(newSchedule({ team: "grounds" as never })))).toBe("Choose a valid team");
    expect(refusal(validateNewSchedule(newSchedule({ team: null as never })))).toBe("Choose a valid team");
    expect(refusal(validateNewSchedule(newSchedule({ team: "" as never })))).toBe("Choose a valid team");
  });

  it("enforces the specialty-tag caps (50 chars, 10 tags)", () => {
    expect(refusal(validateNewSchedule(newSchedule({ specialtyTags: ["x".repeat(51)] })))).toBe(
      "Keep specialty tags within 50 characters",
    );
    expect(refusal(validateNewSchedule(newSchedule({ specialtyTags: Array.from({ length: 11 }, (_, i) => `t${i}`) })))).toBe(
      "Use at most 10 specialty tags",
    );
    expect(validateNewSchedule(newSchedule({ specialtyTags: ["x".repeat(50)] })).ok).toBe(true);
    expect(
      validateNewSchedule(newSchedule({ specialtyTags: Array.from({ length: 10 }, (_, i) => `t${i}`) })).ok,
    ).toBe(true);
  });

  it("refuses empty, duplicated, or out-of-range weekday sets", () => {
    expect(refusal(validateNewSchedule(newSchedule({ weekdays: [] })))).toBe("Choose at least one weekday");
    expect(refusal(validateNewSchedule(newSchedule({ weekdays: [1, 1] })))).toBe("Choose each weekday once");
    expect(refusal(validateNewSchedule(newSchedule({ weekdays: [0] as never })))).toBe("Choose a valid weekday");
    expect(refusal(validateNewSchedule(newSchedule({ weekdays: [8] as never })))).toBe("Choose a valid weekday");
    expect(refusal(validateNewSchedule(newSchedule({ weekdays: ["1"] as never })))).toBe("Choose a valid weekday");
    expect(refusal(validateNewSchedule(newSchedule({ weekdays: [1.5] as never })))).toBe("Choose a valid weekday");
  });

  it("refuses malformed season dates, including whitespace and impossible dates", () => {
    expect(refusal(validateNewSchedule(newSchedule({ seasonStart: "2026-02-30" })))).toBe("Enter the season start date");
    expect(refusal(validateNewSchedule(newSchedule({ seasonStart: " 2026-01-05" })))).toBe("Enter the season start date");
    expect(refusal(validateNewSchedule(newSchedule({ seasonEnd: "2026-13-01" })))).toBe("Enter the season end date");
    expect(refusal(validateNewSchedule(newSchedule({ seasonEnd: "" })))).toBe("Enter the season end date");
  });

  it("refuses an inverted season window and accepts a same-day season", () => {
    expect(refusal(validateNewSchedule(newSchedule({ seasonStart: "2026-03-01", seasonEnd: "2026-01-01" })))).toBe(
      "The season must start on or before its end",
    );
    expect(validateNewSchedule(newSchedule({ seasonStart: "2026-03-29", seasonEnd: "2026-03-29" })).ok).toBe(true);
  });

  it("enforces the 1-52 integer interval bounds", () => {
    for (const bad of [0, -1, 1.5, 53, Number.NaN, "2"]) {
      expect(refusal(validateNewSchedule(newSchedule({ intervalWeeks: bad as never })))).toBe(
        "Generate every 1-52 weeks",
      );
    }
    expect(validateNewSchedule(newSchedule({ intervalWeeks: 1 })).ok).toBe(true);
    expect(validateNewSchedule(newSchedule({ intervalWeeks: 52 })).ok).toBe(true);
  });

  it("refuses a null or non-object input", () => {
    expect(refusal(validateNewSchedule(null as never))).toBe("Name the schedule");
    expect(refusal(validateNewSchedule("schedule" as never))).toBe("Name the schedule");
  });
});

describe("validateScheduleUpdate: one-sided edits + null-clears", () => {
  it("accepts a one-sided date edit that keeps the window ordered", () => {
    const end = validateScheduleUpdate({ seasonEnd: "2026-04-01" }, CURRENT);
    expect(end.ok).toBe(true);
    if (!end.ok) throw new Error("expected ok");
    expect(end.value.seasonEnd).toBe("2026-04-01");
    expect(end.value.seasonStart).toBeUndefined();

    const start = validateScheduleUpdate({ seasonStart: "2026-01-01" }, CURRENT);
    expect(start.ok).toBe(true);
    if (!start.ok) throw new Error("expected ok");
    expect(start.value.seasonStart).toBe("2026-01-01");
  });

  it("refuses a one-sided edit that inverts the window against the stored counterpart", () => {
    expect(refusal(validateScheduleUpdate({ seasonEnd: "2026-01-01" }, CURRENT))).toBe(
      "The season must start on or before its end",
    );
    expect(refusal(validateScheduleUpdate({ seasonStart: "2026-04-01" }, CURRENT))).toBe(
      "The season must start on or before its end",
    );
  });

  it("clears team/zoneId with null and keeps them on undefined", () => {
    const cleared = validateScheduleUpdate({ team: null, zoneId: null }, CURRENT);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) throw new Error("expected ok");
    expect(cleared.value.team).toBeNull();
    expect(cleared.value.zoneId).toBeNull();

    const untouched = validateScheduleUpdate({ title: "New name" }, CURRENT);
    if (!untouched.ok) throw new Error("expected ok");
    expect(untouched.value.team).toBeUndefined();
    expect(untouched.value.zoneId).toBeUndefined();
  });

  it("validates each provided field on its own", () => {
    expect(refusal(validateScheduleUpdate({ title: "   " }, CURRENT))).toBe("Name the schedule");
    expect(refusal(validateScheduleUpdate({ team: "grounds" as never }, CURRENT))).toBe("Choose a valid team");
    expect(refusal(validateScheduleUpdate({ zoneId: "   " }, CURRENT))).toBe("Choose a valid zone");
    expect(refusal(validateScheduleUpdate({ intervalWeeks: 0 }, CURRENT))).toBe("Generate every 1-52 weeks");
    expect(refusal(validateScheduleUpdate({ weekdays: [] }, CURRENT))).toBe("Choose at least one weekday");
    expect(refusal(validateScheduleUpdate({ weekdays: [1, 1] }, CURRENT))).toBe("Choose each weekday once");
  });

  it("refuses a non-array specialtyTags update (the message copy is wrong — see test report)", () => {
    // Filing note: the refusal message reuses the team copy ("Choose a valid
    // team"); pinned as a refusal only so the test survives the copy fix.
    const result = validateScheduleUpdate({ specialtyTags: "roses" as never }, CURRENT);
    expect(result.ok).toBe(false);
  });

  it("accepts a valid full update and trims the title", () => {
    const result = validateScheduleUpdate(
      { title: "  Pruning round  ", team: "lawn", specialtyTags: [" hedges "], intervalWeeks: 3, weekdays: [5] },
      CURRENT,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value).toEqual({
      title: "Pruning round",
      team: "lawn",
      specialtyTags: ["hedges"],
      intervalWeeks: 3,
      weekdays: [5],
    });
  });
});

describe("validateScheduleGeneration: window + run id", () => {
  it("accepts an ordered window and trims the run id", () => {
    const result = validateScheduleGeneration({ scheduleId: " sched-1 ", fromDate: "2026-01-01", toDate: "2026-03-29", runId: " run-1 " });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value).toEqual({ scheduleId: "sched-1", fromDate: "2026-01-01", toDate: "2026-03-29", runId: "run-1" });
  });

  it("leaves runId absent when missing or whitespace-only (the seam mints one)", () => {
    const bare = validateScheduleGeneration({ scheduleId: "sched-1", fromDate: "2026-01-01", toDate: "2026-03-29" });
    expect(bare.ok).toBe(true);
    if (!bare.ok) throw new Error("expected ok");
    expect(bare.value.runId).toBeUndefined();

    const blank = validateScheduleGeneration({ scheduleId: "sched-1", fromDate: "2026-01-01", toDate: "2026-03-29", runId: "   " });
    expect(blank.ok).toBe(true);
    if (!blank.ok) throw new Error("expected ok");
    expect(blank.value.runId).toBeUndefined();
  });

  it("refuses a missing schedule, malformed dates, and an inverted window", () => {
    expect(refusal(validateScheduleGeneration({ scheduleId: "  ", fromDate: "2026-01-01", toDate: "2026-03-29" }))).toBe(
      "Choose a schedule",
    );
    expect(refusal(validateScheduleGeneration({ scheduleId: "s", fromDate: "2026-02-30", toDate: "2026-03-01" }))).toBe(
      "Enter the generation start date",
    );
    expect(refusal(validateScheduleGeneration({ scheduleId: "s", fromDate: "2026-01-01", toDate: "" }))).toBe(
      "Enter the generation end date",
    );
    expect(refusal(validateScheduleGeneration({ scheduleId: "s", fromDate: "2026-03-01", toDate: "2026-01-01" }))).toBe(
      "The window must start on or before its end",
    );
  });

  it("accepts a single-day generation window", () => {
    expect(
      validateScheduleGeneration({ scheduleId: "s", fromDate: "2026-01-05", toDate: "2026-01-05" }).ok,
    ).toBe(true);
  });
});
