import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateNewSchedule, validateScheduleUpdate } from "./schedule-validation";
import type { GroundworkNewSchedule } from "./schedule-types";

// F-062 rework guards (gv-tester findings): the migration 0007 text is
// pinned against the file (the 0004 zones-guards precedent), and the
// schedule-validation module's robustness contract is pinned — a
// non-array or non-string specialtyTags input is REFUSED with schedule-form
// copy, never character-iterated or crashed on (the validateTaskZoneId(42)
// defensive-refusal precedent). All assertions are on file text and pure
// functions (text-only working agreement); no live database is touched.

const SCHEDULES_SQL = (): string =>
  readFileSync(
    new URL("../../supabase/migrations/0007_schedules.sql", import.meta.url),
    "utf8",
  );

function newSchedule(
  overrides: Partial<GroundworkNewSchedule> = {},
): GroundworkNewSchedule {
  return {
    title: "Rose deadheading",
    seasonStart: "2026-03-02",
    seasonEnd: "2026-03-29",
    intervalWeeks: 1,
    weekdays: [1],
    ...overrides,
  };
}

describe("migration 0007 guard (F-062 — the 0004 schema-inspection precedent)", () => {
  it("carries the village key on every row as a not-null column (§7.15)", () => {
    const text = SCHEDULES_SQL();
    expect(text).toMatch(/create table public\.schedules/);
    expect(text).toMatch(/village_key text not null/);
  });

  it("pins the interval/weekday/season checks at the table level", () => {
    const text = SCHEDULES_SQL();
    expect(text).toMatch(/interval_weeks between 1 and 52/);
    expect(text).toMatch(/cardinality\(weekdays\) between 1 and 7/);
    expect(text).toMatch(/weekdays <@ array\[1, 2, 3, 4, 5, 6, 7\]/);
    expect(text).toMatch(/season_start date not null/);
    expect(text).toMatch(/season_end date not null/);
  });

  it("enables RLS and ships NO delete policy for schedules (§7.17 correct-forward)", () => {
    const text = SCHEDULES_SQL();
    expect(text).toMatch(
      /alter table public\.schedules enable row level security/,
    );
    expect(text).toMatch(/on public\.schedules for select/);
    expect(text).toMatch(/on public\.schedules for insert/);
    expect(text).toMatch(/on public\.schedules for update/);
    expect(text).not.toMatch(/on public\.schedules for delete/);
    expect(text).not.toMatch(/drop table/);
  });

  it("adds the generated-task provenance columns to tasks (§8, null = captured)", () => {
    const text = SCHEDULES_SQL();
    expect(text).toMatch(
      /alter table public\.tasks\s+add column schedule_id uuid references public\.schedules \(id\),\s+add column generation_run_id uuid,\s+add column scheduled_for date;/,
    );
  });

  it("stays additive-only on the schedules side: no existing table is dropped", () => {
    expect(SCHEDULES_SQL()).not.toMatch(/drop /);
  });
});

describe("schedule-validation robustness (F-062 rework — tester findings)", () => {
  it("refuses a non-array specialtyTags CREATE with schedule-form copy", () => {
    const result = validateNewSchedule(
      newSchedule({ specialtyTags: "roses" as never }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toBe("Use a list of specialty tags");
  });

  it("refuses a non-array specialtyTags UPDATE with schedule-form copy (the fixed copy)", () => {
    const result = validateScheduleUpdate(
      { specialtyTags: "roses" as never },
      { seasonStart: "2026-03-02", seasonEnd: "2026-03-29" },
    );
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toBe("Use a list of specialty tags");
  });

  it("refuses a non-string tag defensively instead of crashing (create + update)", () => {
    const createResult = validateNewSchedule(
      newSchedule({ specialtyTags: [42 as never] }),
    );
    expect(createResult.ok).toBe(false);
    if (createResult.ok) throw new Error("expected refusal");
    expect(createResult.message).toBe("Use a list of specialty tags");
    const updateResult = validateScheduleUpdate(
      { specialtyTags: [42 as never] },
      { seasonStart: "2026-03-02", seasonEnd: "2026-03-29" },
    );
    expect(updateResult.ok).toBe(false);
    if (updateResult.ok) throw new Error("expected refusal");
    expect(updateResult.message).toBe("Use a list of specialty tags");
  });
});
