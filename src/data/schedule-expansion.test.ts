import { describe, expect, it } from "vitest";
import { dayToLocalDate, expandSchedule, isoWeekday, localDayNumber } from "./schedule-expansion";
import type { GroundworkSchedule } from "./schedule-types";

// gv-tester suite (F-062, 2026-12-05). Pins the pure expansion engine's
// calendar contract (spec AC 3): determinism, inclusive season/window
// bounds, ISO weekday math, interval anchoring, and malformed-input
// refusal. All dates below are verified calendar facts (2026-01-05 is a
// Monday; 2026-03-29 a Sunday; 2028-02-29 a Tuesday; US DST 2026 starts
// Mar 8). Text-only working agreement: assertions on returned values only.

/** A weekly Monday schedule across Jan 5 - Mar 29 2026 (12 Mondays). */
function schedule(overrides: Partial<GroundworkSchedule> = {}): GroundworkSchedule {
  return {
    id: "sched-1",
    villageKey: "village-a",
    title: "Rose deadheading",
    seasonStart: "2026-01-05",
    seasonEnd: "2026-03-29",
    intervalWeeks: 1,
    weekdays: [1],
    createdBy: "pm@village.test",
    createdAt: "2026-01-01T00:00:00.000Z",
    retired: false,
    ...overrides,
  };
}

const MONDAYS_FULL_SEASON = [
  "2026-01-05",
  "2026-01-12",
  "2026-01-19",
  "2026-01-26",
  "2026-02-02",
  "2026-02-09",
  "2026-02-16",
  "2026-02-23",
  "2026-03-02",
  "2026-03-09",
  "2026-03-16",
  "2026-03-23",
];

function dates(schedule: GroundworkSchedule, from: string, to: string): string[] {
  return expandSchedule(schedule, from, to).map((i) => i.scheduledFor);
}

describe("schedule-expansion: localDayNumber round-trip guard", () => {
  it("accepts real calendar dates and rejects impossible ones", () => {
    expect(localDayNumber("2026-01-05")).toBe(20458);
    expect(localDayNumber("2028-02-29")).not.toBeNull(); // leap year
    expect(localDayNumber("2026-02-30")).toBeNull(); // Feb 30 must not become Mar 2
    expect(localDayNumber("2026-13-01")).toBeNull(); // month 13
    expect(localDayNumber("2026-00-10")).toBeNull(); // month 0
    expect(localDayNumber("2026-01-00")).toBeNull(); // day 0
    expect(localDayNumber("2026-1-05")).toBeNull(); // no zero padding
    expect(localDayNumber("2026-01-05 ")).toBeNull(); // trailing space
    expect(localDayNumber("")).toBeNull();
    expect(localDayNumber("not-a-date")).toBeNull();
    expect(localDayNumber("2029-02-29")).toBeNull(); // non-leap Feb 29
  });

  it("dayToLocalDate inverts localDayNumber exactly", () => {
    expect(dayToLocalDate(localDayNumber("2026-01-05") as number)).toBe("2026-01-05");
    expect(dayToLocalDate(localDayNumber("2028-02-29") as number)).toBe("2028-02-29");
  });

  it("isoWeekday maps ISO numbering (1=Monday ... 7=Sunday)", () => {
    expect(isoWeekday(localDayNumber("2026-01-05") as number)).toBe(1); // Monday
    expect(isoWeekday(localDayNumber("2026-01-10") as number)).toBe(6); // Saturday
    expect(isoWeekday(localDayNumber("2026-01-11") as number)).toBe(7); // Sunday
    expect(isoWeekday(localDayNumber("2026-03-29") as number)).toBe(7); // Sunday
  });
});

describe("schedule-expansion: determinism (AC 3)", () => {
  it("same inputs produce an identical instance set", () => {
    const s = schedule();
    const a = expandSchedule(s, "2026-01-01", "2026-03-29");
    const b = expandSchedule(s, "2026-01-01", "2026-03-29");
    expect(a).toEqual(b);
    expect(a).toEqual(MONDAYS_FULL_SEASON.map((scheduledFor) => ({ scheduledFor })));
  });

  it("weekday array order does not affect the expansion", () => {
    const s = schedule({ weekdays: [3, 1] });
    const t = schedule({ weekdays: [1, 3] });
    expect(expandSchedule(s, "2026-01-01", "2026-03-29")).toEqual(
      expandSchedule(t, "2026-01-01", "2026-03-29"),
    );
  });

  it("expansion does not mutate the schedule (weekdays array intact)", () => {
    const s = schedule({ weekdays: [1, 3] });
    const snapshot = [...s.weekdays];
    expandSchedule(s, "2026-01-01", "2026-01-31");
    expect(s.weekdays).toEqual(snapshot);
  });
});

describe("schedule-expansion: season/window bounds (AC 3)", () => {
  it("occurrences before seasonStart and after seasonEnd are clipped away", () => {
    const s = schedule();
    expect(dates(s, "2025-01-01", "2027-12-31")).toEqual(MONDAYS_FULL_SEASON);
    expect(dates(s, "2025-12-01", "2026-01-04")).toEqual([]); // before season
    expect(dates(s, "2026-03-30", "2026-06-30")).toEqual([]); // after season
  });

  it("season edges are inclusive on both ends", () => {
    expect(dates(schedule(), "2026-01-05", "2026-01-05")).toEqual(["2026-01-05"]);
    expect(dates(schedule({ weekdays: [7] }), "2026-03-29", "2026-03-29")).toEqual([
      "2026-03-29",
    ]);
  });

  it("a generation window inside the season misses on non-occurrence days", () => {
    expect(dates(schedule(), "2026-01-06", "2026-01-11")).toEqual([]); // Tue-Mon gap
  });

  it("generation windows clip against the season on both sides", () => {
    const s = schedule();
    expect(dates(s, "2025-12-01", "2026-01-10")).toEqual(["2026-01-05"]); // left clip
    expect(dates(s, "2026-03-20", "2026-04-15")).toEqual(["2026-03-23"]); // right clip
    expect(dates(s, "2026-03-25", "2026-04-15")).toEqual([]); // only Mar 30 remains, out of season
  });

  it("fromDate after toDate expands to nothing", () => {
    expect(dates(schedule(), "2026-02-01", "2026-01-01")).toEqual([]);
  });

  it("an inverted season window (start after end) expands to nothing", () => {
    expect(
      dates(schedule({ seasonStart: "2026-03-01", seasonEnd: "2026-01-01" }), "2026-01-01", "2026-12-31"),
    ).toEqual([]);
  });

  it("malformed season/window dates expand to nothing (never throw)", () => {
    const s = schedule();
    expect(dates(schedule({ seasonStart: "2026-02-30" }), "2026-01-01", "2026-03-01")).toEqual([]);
    expect(dates(schedule({ seasonEnd: "2026-13-01" }), "2026-01-01", "2026-03-01")).toEqual([]);
    expect(dates(s, "2026-02-30", "2026-03-01")).toEqual([]);
    expect(dates(s, "2026-01-01", "not-a-date")).toEqual([]);
  });
});

describe("schedule-expansion: weekday math", () => {
  it("fires only on the listed ISO weekdays", () => {
    expect(dates(schedule({ weekdays: [7] }), "2026-01-01", "2026-01-31")).toEqual([
      "2026-01-11",
      "2026-01-18",
      "2026-01-25",
    ]);
  });

  it("multiple weekdays interleave date-ascending", () => {
    const got = dates(schedule({ weekdays: [1, 3] }), "2026-01-05", "2026-01-12");
    expect(got).toEqual(["2026-01-05", "2026-01-07", "2026-01-12"]);
  });

  it("empty or out-of-range weekday sets expand to nothing", () => {
    expect(dates(schedule({ weekdays: [] }), "2026-01-01", "2026-03-29")).toEqual([]);
    expect(dates(schedule({ weekdays: [0, 8] as never[] }), "2026-01-01", "2026-03-29")).toEqual([]);
  });
});

describe("schedule-expansion: interval anchoring (AC 3)", () => {
  it("intervalWeeks=2 keeps exact 14-day spacing anchored at seasonStart", () => {
    const s = schedule({ intervalWeeks: 2 });
    expect(dates(s, "2026-01-01", "2026-03-29")).toEqual([
      "2026-01-05",
      "2026-01-19",
      "2026-02-02",
      "2026-02-16",
      "2026-03-02",
      "2026-03-16",
    ]);
  });

  it("intervalWeeks=3 and 4 skip whole weeks from the anchor", () => {
    expect(dates(schedule({ intervalWeeks: 3 }), "2026-01-01", "2026-03-29")).toEqual([
      "2026-01-05",
      "2026-01-26",
      "2026-02-16",
      "2026-03-09",
    ]);
    expect(dates(schedule({ intervalWeeks: 4 }), "2026-01-01", "2026-03-29")).toEqual([
      "2026-01-05",
      "2026-02-02",
      "2026-03-02",
    ]);
  });

  it("a mid-week seasonStart anchors the grid without losing the first listed weekday", () => {
    // seasonStart Wed Jan 7; Mondays at diff 5,12,19,... -> weeks 0,2,4,...
    const s = schedule({ seasonStart: "2026-01-07", intervalWeeks: 2 });
    expect(dates(s, "2026-01-01", "2026-03-29")).toEqual([
      "2026-01-12",
      "2026-01-26",
      "2026-02-09",
      "2026-02-23",
      "2026-03-09",
      "2026-03-23",
    ]);
  });

  it("two overlapping generation windows agree on shared occurrences (no re-phase)", () => {
    const s = schedule({ intervalWeeks: 2 });
    const early = dates(s, "2026-01-01", "2026-02-15");
    const late = dates(s, "2026-02-01", "2026-03-29");
    const overlap = early.filter((d) => d >= "2026-02-01");
    expect(late.slice(0, overlap.length)).toEqual(overlap);
  });

  it("degenerate intervalWeeks coerce to weekly (validation refuses them at the seam)", () => {
    const weekly = dates(schedule({ intervalWeeks: 1 }), "2026-01-01", "2026-01-31");
    expect(dates(schedule({ intervalWeeks: 0 }), "2026-01-01", "2026-01-31")).toEqual(weekly);
    expect(dates(schedule({ intervalWeeks: -2 }), "2026-01-01", "2026-01-31")).toEqual(weekly);
    expect(dates(schedule({ intervalWeeks: Number.NaN }), "2026-01-01", "2026-01-31")).toEqual(weekly);
    expect(dates(schedule({ intervalWeeks: 1.5 }), "2026-01-01", "2026-01-31")).toEqual(weekly);
  });
});

describe("schedule-expansion: calendar edge cases", () => {
  it("leap-day 2028-02-29 (Tuesday) is reachable; 2029 has no Feb 29", () => {
    const leap = schedule({ seasonStart: "2028-02-01", seasonEnd: "2028-03-01", weekdays: [2] });
    expect(dates(leap, "2028-02-01", "2028-03-01")).toEqual([
      "2028-02-01",
      "2028-02-08",
      "2028-02-15",
      "2028-02-22",
      "2028-02-29",
    ]);
    const plain = schedule({ seasonStart: "2029-02-01", seasonEnd: "2029-03-01", weekdays: [2] });
    expect(dates(plain, "2029-02-01", "2029-03-01")).not.toContain("2029-02-29");
  });

  it("a season spanning the US DST change keeps weekly spacing (UTC day math)", () => {
    const s = schedule({ seasonStart: "2026-03-01", seasonEnd: "2026-03-15", weekdays: [1] });
    expect(dates(s, "2026-03-01", "2026-03-15")).toEqual(["2026-03-02", "2026-03-09"]);
  });

  it("every-day schedules produce one instance per day, distinct and ascending", () => {
    const s = schedule({ weekdays: [1, 2, 3, 4, 5, 6, 7] });
    const got = dates(s, "2026-01-05", "2026-01-18");
    expect(got).toHaveLength(14);
    expect(new Set(got).size).toBe(14);
    expect(got).toEqual([...got].sort());
  });

  it("a one-day season fires exactly once when the weekday matches", () => {
    expect(dates(schedule(), "2026-01-05", "2026-01-05")).toHaveLength(1);
    expect(dates(schedule({ weekdays: [2] }), "2026-01-05", "2026-01-05")).toHaveLength(0);
  });
});
