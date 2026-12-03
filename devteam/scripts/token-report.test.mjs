// F-051 (PROP-29): unit tests for the token cost accounting rollup over the
// orchestrator's tokenLog (state.json). Pure module + committed fixture
// (token-report.fixture.json, synthetic numbers) -- every assertion is
// numeric, and no real state.json, queue, or token API is touched. Node
// environment by default (no jsdom pragma; no DOM here).
//
// Fixture defect map (hand-computed):
//   * over-2M line:  F-046 builder/build 3.2M, F-047 builder/build 3.5M
//   * nudge >= its phase turn: F-047 pm-nudge 0.8M == its pm turn 0.8M
//     (the other two nudges are below their phase turns on purpose)
//   * threshold-crossing without a recorded breaker firing: F-046 builder
//     build 3.2M (over the 3.0M builder threshold, no firing). The other two
//     crossings (F-047 builder 3.5M, F-047 pm 1.2M) carry recorded firings
//     and are suppressed -- that pairing IS the PROP-24 staleness detector.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  buildTokenReport,
  parseBreakerFirings,
  renderTokenReportSection,
} from "./lib/token-report.mjs";

const FIXTURE = JSON.parse(
  readFileSync(new URL("./token-report.fixture.json", import.meta.url), "utf8"),
);

// Firings as the run.mjs wiring would parse them out of the review-notes dir:
// they cover the F-047 builder 3.5M turn (13:45 firing, turn ends 14:00) and
// the F-047 pm 1.2M turn (14:50 firing, turn ends 15:00), and deliberately do
// NOT cover the F-046 builder 3.2M turn (09:00, before both firings).
const FIRINGS = [
  { at: "2026-12-03T13:45:00.000Z", agent: "builder", phase: "build" },
  { at: "2026-12-03T14:50:00.000Z", agent: "pm", phase: "pm" },
];

function fixtureReport() {
  return buildTokenReport(FIXTURE, { breakerFirings: FIRINGS });
}

describe("token cost rollup (F-051, PROP-29)", () => {
  it("window total equals the fixture's sums (turns, input, output, range)", () => {
    const r = fixtureReport();
    expect(r.window.turns).toBe(15);
    expect(r.window.input).toBe(20_400_000);
    expect(r.window.output).toBe(268_000);
    expect(r.window.from).toBe("2026-12-02T09:00:00.000Z");
    expect(r.window.to).toBe("2026-12-03T16:00:00.000Z");
  });

  it("per-feature totals sorted by input descending", () => {
    const r = fixtureReport();
    expect(r.features.map((f) => f.feature)).toEqual(["F-045", "F-046", "F-047", "(repo)"]);
    expect(r.features.map((f) => f.input)).toEqual([7_450_000, 6_350_000, 6_300_000, 300_000]);
    expect(r.features.map((f) => f.turns)).toEqual([6, 4, 4, 1]);
    expect(r.features[0].phases).toEqual(["build", "pm", "pm-nudge", "test"]);
    expect(r.features[1].phases).toEqual(["build", "test", "test-nudge"]);
    expect(r.features[2].phases).toEqual(["build", "pm", "pm-nudge"]);
    expect(r.features[3].phases).toEqual(["optimize"]);
  });

  it("day delta only where a prior day's data is present in the window", () => {
    const r = fixtureReport();
    // F-045 spans both days: latest 1.9M minus prior 5.55M.
    expect(r.features[0].delta).toEqual({
      latestDay: "2026-12-03",
      latestInput: 1_900_000,
      priorDay: "2026-12-02",
      priorInput: 5_550_000,
      input: -3_650_000,
    });
    // Single-day features carry no delta.
    expect(r.features[1].delta).toBeNull();
    expect(r.features[2].delta).toBeNull();
    expect(r.features[3].delta).toBeNull();
  });

  it("per-agent per-phase average input", () => {
    const r = fixtureReport();
    expect(r.agents).toEqual([
      { agent: "builder", phase: "build", turns: 6, avgInput: 2_150_000 },
      { agent: "optimizer", phase: "optimize", turns: 1, avgInput: 300_000 },
      { agent: "pm", phase: "pm", turns: 3, avgInput: 900_000 },
      { agent: "pm", phase: "pm-nudge", turns: 2, avgInput: 725_000 },
      { agent: "tester", phase: "test", turns: 2, avgInput: 1_000_000 },
      { agent: "tester", phase: "test-nudge", turns: 1, avgInput: 1_050_000 },
    ]);
  });

  it("defect list: exactly the fixture's over-2M turns", () => {
    const r = fixtureReport();
    expect(r.defects.overLine).toEqual([
      { at: "2026-12-03T09:00:00.000Z", agent: "builder", feature: "F-046", phase: "build", input: 3_200_000 },
      { at: "2026-12-03T14:00:00.000Z", agent: "builder", feature: "F-047", phase: "build", input: 3_500_000 },
    ]);
  });

  it("defect list: exactly the nudge turn whose input >= its phase turn's", () => {
    const r = fixtureReport();
    expect(r.defects.nudgeHeavy).toEqual([
      {
        at: "2026-12-03T12:30:00.000Z",
        agent: "pm",
        feature: "F-047",
        phase: "pm-nudge",
        input: 800_000,
        basePhase: "pm",
        phaseTurnAt: "2026-12-03T12:00:00.000Z",
        phaseTurnInput: 800_000,
      },
    ]);
  });

  it("defect list: exactly the threshold crossing with no recorded breaker firing", () => {
    const r = fixtureReport();
    // F-046 builder 3.2M (no firing covers it) only: the F-047 3.5M builder
    // and 1.2M pm crossings are suppressed by their recorded firings.
    expect(r.defects.thresholdNoBreaker).toEqual([
      {
        at: "2026-12-03T09:00:00.000Z",
        agent: "builder",
        feature: "F-046",
        phase: "build",
        input: 3_200_000,
        threshold: 3_000_000,
      },
    ]);
  });

  it("a crossing exactly AT the threshold is not flagged (breaker semantics: input > limit)", () => {
    const r = buildTokenReport([
      { at: "2026-12-03T10:00:00.000Z", agent: "builder", feature: "F-000", phase: "build", input: 3_000_000, output: 1_000 },
    ]);
    expect(r.defects.thresholdNoBreaker).toEqual([]);
    // ...while the standing 2M line still catches it (strictly greater).
    expect(r.defects.overLine.map((t) => t.input)).toEqual([3_000_000]);
  });

  it("a nudge with no phase turn in the window is not flagged (nothing to compare)", () => {
    const r = buildTokenReport([
      { at: "2026-12-03T10:00:00.000Z", agent: "pm", feature: "F-000", phase: "pm-nudge", input: 5_000_000, output: 1_000 },
    ]);
    expect(r.defects.nudgeHeavy).toEqual([]);
  });

  it("empty and malformed windows roll up to zeros without throwing", () => {
    const r = buildTokenReport([]);
    expect(r.window).toEqual({ turns: 0, input: 0, output: 0, from: null, to: null });
    expect(r.features).toEqual([]);
    expect(r.agents).toEqual([]);
    expect(r.defects).toEqual({ overLine: [], nudgeHeavy: [], thresholdNoBreaker: [] });
    // Entries missing input or at are skipped, not mis-summed.
    const malformed = buildTokenReport([
      { agent: "builder", feature: "F-000", phase: "build", input: 9_000_000 },
      null,
      { at: "2026-12-03T10:00:00.000Z", agent: "builder", feature: "F-000", phase: "build" },
    ]);
    expect(malformed.window.turns).toBe(0);
    expect(malformed.defects.overLine).toEqual([]);
  });

  it("parseBreakerFirings extracts agent/phase/at from review-note headings only", () => {
    const firings = parseBreakerFirings([
      [
        "# Incident notes: input-breaker (started 2026-12-03)",
        "",
        "## 2026-12-03T13:45:00.000Z -- builder/build session retired by the input breaker at 3.02M input (threshold 3.0M)",
        "",
        "body text",
        "",
        "## 2026-12-03T14:50:00.000Z -- pm/pm session retired by the input breaker at 1.21M input (threshold 1.0M)",
        "",
        "## 2026-12-03T15:00:00.000Z -- some unrelated note title",
        "",
        "not a heading: builder/build session retired by the input breaker",
      ].join("\n"),
      null,
      42,
    ]);
    expect(firings).toEqual([
      { at: "2026-12-03T13:45:00.000Z", agent: "builder", phase: "build" },
      { at: "2026-12-03T14:50:00.000Z", agent: "pm", phase: "pm" },
    ]);
  });

  it("rendered section: titled, states the 50-entry cap, lists features and defects", () => {
    const text = renderTokenReportSection(fixtureReport()).join("\n");
    expect(text).toContain("## Token cost rollup (PROP-29, F-051)");
    expect(text).toContain("LAST 50 ENTRIES");
    expect(text).toContain("never all-time");
    expect(text).toContain("input 20.40M / output 0.27M");
    expect(text).toContain("| F-045 | 7.45M | 6 | build, pm, pm-nudge, test | -3.65M |");
    expect(text).toContain("| (repo) | 0.30M | 1 | optimize | (no prior day in window) |");
    expect(text).toContain("| builder | build | 6 | 2.15M |");
    expect(text).toContain("input > 2.00M: 2 turn(s)");
    expect(text).toContain("- 2026-12-03T09:00:00Z builder/F-046 build 3.20M");
    expect(text).toContain("nudge turn >= its phase turn: 1 turn(s)");
    expect(text).toContain("(>= its pm turn 0.80M at 2026-12-03T12:00:00Z)");
    expect(text).toContain("threshold-crossing without a recorded breaker firing: 1 turn(s)");
    expect(text).toContain("- 2026-12-03T09:00:00Z builder/F-046 build 3.20M (builder threshold 3.00M)");
  });

  it("rendered section degrades gracefully on an empty rollup", () => {
    const text = renderTokenReportSection(buildTokenReport([])).join("\n");
    expect(text).toContain("## Token cost rollup (PROP-29, F-051)");
    expect(text).toContain("0 turn(s)");
    expect(text).toContain("(no turns in window)");
    expect(text).toContain("input > 2.00M: 0 turn(s)");
  });
});
