import { describe, expect, it } from "vitest";
import { validateNewTask } from "./task-validation";

// gv-tester suite (F-062, 2026-12-05). Pins the provenance/routing
// passthrough validateNewTask gained for GENERATED tasks (spec AC 4):
// provenance fields present when the schedules slice creates a task, and —
// the F-021 regression guard — a CAPTURE's input leaves every provenance
// and routing field absent (capture never tags or pre-assigns a task).

function generated(overrides: Record<string, unknown> = {}) {
  return {
    description: "Rose deadheading",
    team: "gardening",
    specialtyTags: ["  roses ", "", "pruning"],
    scheduleId: " sched-1 ",
    generationRunId: " run-2026-w1 ",
    scheduledFor: "2026-01-05",
    ...overrides,
  };
}

describe("validateNewTask: generated-task provenance passthrough (AC 4)", () => {
  it("passes a generated task's routing tags and provenance through, trimmed", () => {
    const result = validateNewTask(generated() as never);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.team).toBe("gardening");
    expect(result.value.specialtyTags).toEqual(["roses", "pruning"]);
    expect(result.value.scheduleId).toBe("sched-1");
    expect(result.value.generationRunId).toBe("run-2026-w1");
    expect(result.value.scheduledFor).toBe("2026-01-05");
  });

  it("drops empty and whitespace-only provenance fields", () => {
    const result = validateNewTask(
      generated({ scheduleId: "   ", generationRunId: "", scheduledFor: undefined }) as never,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.scheduleId).toBeUndefined();
    expect(result.value.generationRunId).toBeUndefined();
    expect(result.value.scheduledFor).toBeUndefined();
  });

  it("drops an invalid team (defensive membership check) and empty tags", () => {
    const result = validateNewTask(generated({ team: "grounds", specialtyTags: ["", "   "] }) as never);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.team).toBeUndefined();
    expect(result.value.specialtyTags).toBeUndefined();
  });

  it("keeps provenance alongside a zone reference and a resident", () => {
    const result = validateNewTask(
      generated({
        zoneId: "zone-1",
        resident: { unit: "12B" },
        location: { source: "gps", lat: 51.4, lon: -0.1, accuracyM: 5 },
      }) as never,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.scheduleId).toBe("sched-1");
    expect(result.value.zoneId).toBe("zone-1");
  });
});

describe("validateNewTask: capture regression (F-021 — capture never tags)", () => {
  it("a bare capture leaves every provenance and routing field absent", () => {
    const result = validateNewTask({ description: "  Trim the hedge  " });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value).toEqual({
      description: "Trim the hedge",
      photos: [],
      location: { source: "none" },
    });
  });

  it("a GPS capture with zone + resident still carries no provenance", () => {
    const result = validateNewTask({
      description: "Fix the gate",
      location: { source: "gps", lat: 51.4, lon: -0.1, accuracyM: 5 },
      zoneId: "zone-1",
      resident: { unit: "3A" },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.team).toBeUndefined();
    expect(result.value.specialtyTags).toBeUndefined();
    expect(result.value.scheduleId).toBeUndefined();
    expect(result.value.generationRunId).toBeUndefined();
    expect(result.value.scheduledFor).toBeUndefined();
  });
});
