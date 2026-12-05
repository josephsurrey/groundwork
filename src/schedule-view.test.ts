// Schedules view-model tests (F-063): the ahead view's pure math — horizon
// window, Monday-based week grouping, recurrence summary. Pure logic, no
// DOM: runs in node (the F-029 classification — no jsdom pragma).
import { describe, expect, it } from "vitest";
import {
  AHEAD_HORIZON_WEEKS,
  aheadHorizon,
  aheadWeeks,
  localToday,
  recurrenceSummary,
  weekStartDate,
} from "./schedule-view";
import type { GroundworkTask } from "./data/types";

/** A generated task fixture with the given provenance. */
function generated(
  id: string,
  scheduledFor: string,
  overrides: Partial<GroundworkTask> = {},
): GroundworkTask {
  return {
    id,
    villageKey: "default",
    description: `Generated task ${id}`,
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "pm@groundwork.test",
    createdAt: "2026-12-05T09:00:00.000Z",
    scheduleId: "schedule-0001",
    scheduledFor,
    ...overrides,
  };
}

/** A plain captured task (no provenance) — never enters the ahead view. */
function captured(id: string): GroundworkTask {
  return {
    id,
    villageKey: "default",
    description: `Captured task ${id}`,
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: "2026-12-05T09:00:00.000Z",
  };
}

describe("ahead horizon (F-063)", () => {
  it("defaults to the next 4 weeks including today (the planner default flagged at the M6 stage review)", () => {
    expect(AHEAD_HORIZON_WEEKS).toBe(4);
    expect(aheadHorizon("2026-12-05")).toEqual({
      from: "2026-12-05",
      to: "2027-01-01",
    });
  });

  it("crosses month and year boundaries inclusively", () => {
    expect(aheadHorizon("2026-12-31")).toEqual({
      from: "2026-12-31",
      to: "2027-01-27",
    });
    expect(aheadHorizon("2027-02-26")).toEqual({
      from: "2027-02-26",
      to: "2027-03-25",
    });
  });

  it("derives the device's local date deterministically from a given Date", () => {
    expect(localToday(new Date(2026, 11, 5, 14, 30))).toBe("2026-12-05");
    expect(localToday(new Date(2027, 0, 1))).toBe("2027-01-01");
  });
});

describe("week grouping (F-063)", () => {
  it("snaps a date to its Monday (ISO numbering, matching the schedule weekdays)", () => {
    expect(weekStartDate("2026-12-05")).toBe("2026-11-30"); // Saturday
    expect(weekStartDate("2026-12-06")).toBe("2026-11-30"); // Sunday
    expect(weekStartDate("2026-12-07")).toBe("2026-12-07"); // Monday
    expect(weekStartDate("2026-12-13")).toBe("2026-12-07"); // next Sunday
    expect(weekStartDate("2027-01-04")).toBe("2027-01-04"); // year boundary
  });

  it("groups generated tasks in the horizon into ascending Monday weeks", () => {
    const tasks = [
      generated("task-0002", "2026-12-14"),
      generated("task-0001", "2026-12-07"),
      generated("task-0003", "2026-12-28"),
    ];
    const weeks = aheadWeeks(tasks, aheadHorizon("2026-12-05"));
    expect(weeks.map((week) => week.weekStart)).toEqual([
      "2026-12-07",
      "2026-12-14",
      "2026-12-28",
    ]);
    expect(weeks[0].tasks.map((task) => task.id)).toEqual(["task-0001"]);
  });

  it("sorts same-week tasks by date then id, and keeps done tasks listed with their status", () => {
    const tasks = [
      generated("task-0003", "2026-12-08", { status: "done" }),
      generated("task-0002", "2026-12-08"),
    ];
    const weeks = aheadWeeks(tasks, aheadHorizon("2026-12-05"));
    expect(weeks).toHaveLength(1);
    expect(weeks[0].weekStart).toBe("2026-12-07");
    expect(weeks[0].tasks.map((task) => task.id)).toEqual([
      "task-0002",
      "task-0003",
    ]);
    expect(weeks[0].tasks[1].status).toBe("done");
  });

  it("excludes captured tasks and generated tasks outside the horizon", () => {
    const tasks = [
      captured("task-0001"),
      generated("task-0002", "2026-12-04"), // before the horizon
      generated("task-0003", "2026-12-10"),
      generated("task-0004", "2027-01-02"), // past 4 weeks
      generated("task-0005", "2027-01-01"), // the horizon's last day
    ];
    const weeks = aheadWeeks(tasks, aheadHorizon("2026-12-05"));
    const ids = weeks.flatMap((week) => week.tasks.map((task) => task.id));
    expect(ids).toEqual(["task-0003", "task-0005"]);
  });
});

describe("recurrence summary (F-063)", () => {
  it("summarizes weekly and multi-week recurrences with Monday-first weekday labels", () => {
    expect(
      recurrenceSummary({ intervalWeeks: 1, weekdays: [1] }),
    ).toBe("Every week on Mon");
    expect(
      recurrenceSummary({ intervalWeeks: 2, weekdays: [4, 1] }),
    ).toBe("Every 2 weeks on Mon, Thu");
  });
});
