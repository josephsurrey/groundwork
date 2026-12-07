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

  // ------------------------------------------------------------------
  // Tester additions (F-051 verification): boundary + scoping probes the
  // fixture suite does not reach. Same oracle: numeric assertions over
  // synthetic windows, no real state touched.
  // ------------------------------------------------------------------
  const CROSSING = {
    at: "2026-12-03T10:00:00.000Z",
    agent: "builder",
    feature: "F-999",
    phase: "build",
    input: 3_200_000,
    output: 1_000,
  };

  function reportWithFirings(firings, entries = [CROSSING]) {
    return buildTokenReport(entries, { breakerFirings: firings });
  }

  it("tester probe: firing coverage boundary — at the turn's end and exactly 6h back cover it; outside the window or after it do not", () => {
    // A firing lands MID-turn and the entry's `at` is the turn's END, so a
    // covering firing sits at or before `at` within DEFAULT_BREAKER_MATCH_WINDOW_MS.
    // Exactly at the end: covered.
    expect(reportWithFirings([{ at: CROSSING.at, agent: "builder", phase: "build" }]).defects.thresholdNoBreaker).toEqual([]);
    // Exactly 6h before the end (== the window): covered.
    expect(reportWithFirings([{ at: "2026-12-03T04:00:00.000Z", agent: "builder", phase: "build" }]).defects.thresholdNoBreaker).toEqual([]);
    // 6h + 1ms before the end: outside the window -> the crossing is flagged.
    const justOutside = reportWithFirings([{ at: "2026-12-03T03:59:59.999Z", agent: "builder", phase: "build" }]);
    expect(justOutside.defects.thresholdNoBreaker.map((t) => t.at)).toEqual([CROSSING.at]);
    // 1ms AFTER the turn's end: a later turn's firing must not cover an earlier crossing.
    const after = reportWithFirings([{ at: "2026-12-03T10:00:00.001Z", agent: "builder", phase: "build" }]);
    expect(after.defects.thresholdNoBreaker.map((t) => t.at)).toEqual([CROSSING.at]);
  });

  it("tester probe: a firing for the wrong agent or the wrong phase never covers a crossing", () => {
    // Same window, same at, wrong agent: not covered.
    expect(reportWithFirings([{ at: CROSSING.at, agent: "tester", phase: "build" }]).defects.thresholdNoBreaker.map((t) => t.at)).toEqual([CROSSING.at]);
    // Same window, same at, wrong phase: not covered.
    expect(reportWithFirings([{ at: CROSSING.at, agent: "builder", phase: "test" }]).defects.thresholdNoBreaker.map((t) => t.at)).toEqual([CROSSING.at]);
  });

  it("tester probe: nudge pairing is feature-scoped, direction-aware, and takes the closest earlier phase turn", () => {
    const at = (h, m) => `2026-12-03T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`;
    // A nudge with a same-agent base-phase turn only under a DIFFERENT feature is not flagged.
    const crossFeature = buildTokenReport([
      { at: at(9, 0), agent: "pm", feature: "F-AAA", phase: "pm", input: 500_000, output: 1 },
      { at: at(10, 0), agent: "pm", feature: "F-BBB", phase: "pm-nudge", input: 900_000, output: 1 },
    ]);
    expect(crossFeature.defects.nudgeHeavy).toEqual([]);
    // A nudge strictly below its phase turn is not flagged.
    const below = buildTokenReport([
      { at: at(9, 0), agent: "pm", feature: "F-AAA", phase: "pm", input: 800_000, output: 1 },
      { at: at(10, 0), agent: "pm", feature: "F-AAA", phase: "pm-nudge", input: 799_999, output: 1 },
    ]);
    expect(below.defects.nudgeHeavy).toEqual([]);
    // Two earlier same-feature phase turns: the nudge pairs with the CLOSEST one.
    const closest = buildTokenReport([
      { at: at(9, 0), agent: "pm", feature: "F-AAA", phase: "pm", input: 400_000, output: 1 },
      { at: at(10, 0), agent: "pm", feature: "F-AAA", phase: "pm", input: 600_000, output: 1 },
      { at: at(11, 0), agent: "pm", feature: "F-AAA", phase: "pm-nudge", input: 700_000, output: 1 },
    ]);
    expect(closest.defects.nudgeHeavy).toEqual([
      {
        at: at(11, 0),
        agent: "pm",
        feature: "F-AAA",
        phase: "pm-nudge",
        input: 700_000,
        basePhase: "pm",
        phaseTurnAt: at(10, 0),
        phaseTurnInput: 600_000,
      },
    ]);
  });

  it("tester probe: non-finite input values are skipped, not mis-summed", () => {
    // NaN and Infinity pass `typeof === "number"` but are malformed readings;
    // one of them must not poison the whole window's sums.
    const r = buildTokenReport([
      { at: "2026-12-03T09:00:00.000Z", agent: "planner", feature: "F-999", phase: "plan", input: 1_000_000, output: 1 },
      { at: "2026-12-03T10:00:00.000Z", agent: "planner", feature: "F-999", phase: "plan", input: Number.NaN, output: 1 },
      { at: "2026-12-03T11:00:00.000Z", agent: "planner", feature: "F-999", phase: "plan", input: Number.POSITIVE_INFINITY, output: 1 },
    ]);
    expect(r.window.turns).toBe(1);
    expect(r.window.input).toBe(1_000_000);
    expect(r.features).toEqual([
      { feature: "F-999", input: 1_000_000, turns: 1, phases: ["plan"], delta: null },
    ]);
    expect(r.defects).toEqual({ overLine: [], nudgeHeavy: [], thresholdNoBreaker: [] });
  });

  it("tester probe: entries with no agent/feature/phase fall into (unknown) buckets; unkeyed roles are never threshold-flagged", () => {
    const r = buildTokenReport([
      { at: "2026-12-03T09:00:00.000Z", input: 2_500_000, output: 1 },
    ]);
    expect(r.defects.overLine).toEqual([
      { at: "2026-12-03T09:00:00.000Z", agent: "(unknown)", feature: "(unknown)", phase: "(unknown)", input: 2_500_000 },
    ]);
    // No threshold key for "(unknown)" (nor planner/optimizer): F-032's
    // "roles without a key never trip" — overLine only.
    expect(r.defects.thresholdNoBreaker).toEqual([]);
  });

  it("tester probe: equal-input features tie-break by feature id ascending", () => {
    const r = buildTokenReport([
      { at: "2026-12-03T09:00:00.000Z", agent: "planner", feature: "F-002", phase: "plan", input: 1_000_000, output: 1 },
      { at: "2026-12-03T10:00:00.000Z", agent: "planner", feature: "F-001", phase: "plan", input: 1_000_000, output: 1 },
    ]);
    expect(r.features.map((f) => f.feature)).toEqual(["F-001", "F-002"]);
  });

  // The real tokenLog records agent NAMES (recordTurnTokens stores agentId =
  // config.agents[role] ?? role — live state.json shows "gv-builder" etc.),
  // while sessionInputBreaker and the breaker notes are keyed by ROLE. The
  // F-051 verification found the detector dead on that namespace split (a
  // real 50-turn window with crossings at 6.23M/4.99M reported "0 turn(s)");
  // agentToRole bridges it. These tests pin the bridge both ways.
  const NAME_TO_ROLE = { "gv-builder": "builder", "gv-tester": "tester", "gv-pm": "pm" };
  const NAME_CROSSING = {
    at: "2026-12-03T10:00:00.000Z",
    agent: "gv-builder",
    feature: "F-999",
    phase: "build",
    input: 3_200_000,
    output: 1_000,
  };

  it("tester probe (real-schema fidelity): a name-keyed crossing IS flagged once agentToRole bridges the namespaces", () => {
    const r = buildTokenReport([NAME_CROSSING], { agentToRole: NAME_TO_ROLE });
    expect(r.defects.thresholdNoBreaker).toEqual([
      { at: NAME_CROSSING.at, agent: "gv-builder", feature: "F-999", phase: "build", input: 3_200_000, threshold: 3_000_000 },
    ]);
  });

  it("tester probe (real-schema fidelity): a role-id breaker note suppresses a name-keyed crossing through the bridge", () => {
    // The note (and thus parseBreakerFirings) records the ROLE: "builder/build
    // session retired by the input breaker ..."; the turn records the NAME.
    const noteFirings = parseBreakerFirings([
      "## 2026-12-03T09:45:00.000Z — builder/build session retired by the input breaker at 3.02M input (threshold 3.0M)",
    ]);
    expect(noteFirings).toEqual([{ at: "2026-12-03T09:45:00.000Z", agent: "builder", phase: "build" }]);
    const covered = buildTokenReport([NAME_CROSSING], { agentToRole: NAME_TO_ROLE, breakerFirings: noteFirings });
    expect(covered.defects.thresholdNoBreaker).toEqual([]);
    // ...while a note naming the AGENT NAME (role-namespace miss) does not cover it.
    const notCovered = buildTokenReport([NAME_CROSSING], {
      agentToRole: NAME_TO_ROLE,
      breakerFirings: [{ at: "2026-12-03T09:45:00.000Z", agent: "gv-builder", phase: "build" }],
    });
    expect(notCovered.defects.thresholdNoBreaker.map((t) => t.at)).toEqual([NAME_CROSSING.at]);
  });

  it("tester probe (real-schema fidelity): WITHOUT the bridge a name-keyed crossing is not threshold-flagged (the dead-detector mode)", () => {
    // Pins why the wiring MUST pass agentToRole: with the identity fallback a
    // "gv-builder" turn has no threshold key, so kind-3 stays silently empty.
    const r = buildTokenReport([NAME_CROSSING]);
    expect(r.defects.thresholdNoBreaker).toEqual([]);
    // The agent-agnostic defect kinds still see the turn.
    expect(r.defects.overLine.map((t) => t.input)).toEqual([3_200_000]);
  });
});

// --------------------------------------------------------------------
// F-055 (PROP-31 + PROP-37): per-request observability in the rollup.
// The committed fixture above is LEGACY-shaped (no requestCount/
// maxRequestInput/cachedInput); the extended window here mixes new-field
// entries with a legacy entry so both shapes are exercised in one report.
// --------------------------------------------------------------------
describe("per-request + cachedInput rollup (F-055, PROP-31/37)", () => {
  const EXTENDED = [
    {
      at: "2026-12-04T09:00:00.000Z", agent: "gv-builder", feature: "F-055", phase: "build",
      input: 3_200_000, output: 40_000, reasoning: 10_000, requestCount: 4, maxRequestInput: 2_000_000, cachedInput: 1_600_000,
    },
    {
      at: "2026-12-04T10:00:00.000Z", agent: "gv-builder", feature: "F-055", phase: "build",
      input: 1_800_000, output: 20_000, reasoning: 5_000, requestCount: 2, maxRequestInput: 1_000_000, cachedInput: 900_000,
    },
    {
      at: "2026-12-04T11:00:00.000Z", agent: "gv-tester", feature: "F-055", phase: "test",
      input: 2_500_000, output: 30_000, reasoning: 8_000, requestCount: 1, maxRequestInput: 2_500_000, cachedInput: 0,
    },
    // Legacy-shaped entry (recorded before F-055): no new fields. Must not
    // break the rollup (deliverable 4) and contributes no request data.
    {
      at: "2026-12-04T12:00:00.000Z", agent: "gv-pm", feature: "F-055", phase: "pm",
      input: 900_000, output: 10_000, reasoning: 4_000,
    },
  ];

  it("per-request aggregates: p50/p95 over the avg-request-input samples, max, request counts, >2M-turn request counts", () => {
    const r = buildTokenReport(EXTENDED);
    expect(r.perRequest.agents).toEqual([
      {
        agent: "gv-builder",
        requests: 6,
        turns: 2,
        p50: 800_000, // samples 3.2M/4, 1.8M/2 -> sorted [0.8M, 0.9M]; p50 = lower
        p95: 900_000,
        max: 2_000_000,
        overLine: [{ input: 3_200_000, requests: 4 }],
      },
      {
        agent: "gv-tester",
        requests: 1,
        turns: 1,
        p50: 2_500_000,
        p95: 2_500_000,
        max: 2_500_000,
        overLine: [{ input: 2_500_000, requests: 1 }],
      },
    ]);
    expect(r.perRequest.present).toBe(true);
    // The legacy-shaped pm turn is skipped, never broken.
    expect(r.perRequest.agents.map((a) => a.agent)).not.toContain("gv-pm");
  });

  it("cachedInput summary: populated with a window-wide hit rate; the always-0 turn counts as populated-turn evidence", () => {
    const r = buildTokenReport(EXTENDED);
    expect(r.cached).toEqual({ populated: true, total: 2_500_000, turns: 3, hitRatePct: 29.8 });
  });

  it("legacy window: no per-request data and a definitive cachedInput negative", () => {
    const r = fixtureReport();
    expect(r.perRequest).toEqual({ present: false, agents: [] });
    expect(r.cached).toEqual({ populated: false, total: 0, turns: 0, hitRatePct: 0 });
  });

  it("rendered section: per-agent lines + the cachedInput hit-rate line from the extended window", () => {
    const text = renderTokenReportSection(buildTokenReport(EXTENDED)).join("\n");
    expect(text).toContain(
      "- gv-builder: per-request input p50 0.80M / p95 0.90M (max 2.00M), 6 request(s) in 2 turn(s); >2.00M turns: 3.20M/4 req",
    );
    expect(text).toContain(
      "- gv-tester: per-request input p50 2.50M / p95 2.50M (max 2.50M), 1 request(s) in 1 turn(s); >2.00M turns: 2.50M/1 req",
    );
    expect(text).toContain(
      "- cachedInput (PROP-37): 2.50M cached-input token(s) on 3 turn(s) with the field — hit rate 29.8% of window input",
    );
    expect(text).not.toContain("no requestCount data");
    expect(text).not.toContain("never populated");
  });

  it("rendered section: the legacy fixture renders the explicit no-data + never-populated lines (nothing broken)", () => {
    const text = renderTokenReportSection(fixtureReport()).join("\n");
    expect(text).toContain("(no requestCount data in this window — legacy tokenLog entries)");
    expect(text).toContain(
      "- cachedInput (PROP-37): never populated (0/absent on all 15 turn(s)) — dahl cache-visibility question: definitive negative for this window",
    );
    // The pre-existing section still renders byte-identically around it.
    expect(text).toContain("| builder | build | 6 | 2.15M |");
    expect(text).toContain("input > 2.00M: 2 turn(s)");
  });

  // ------------------------------------------------------------------
  // Tester additions (F-055 verification): boundary probes the extended
  // window does not reach. Same oracle: numeric assertions over synthetic
  // windows, no real state touched.
  // ------------------------------------------------------------------
  it("tester probe: requestCount 0 entries (empty sessions) are skipped, never averaged as 0/0 = NaN", () => {
    // recordTurnTokens appends a zero-sum entry (input 0, requestCount 0) for
    // a session with no assistant messages; the rc < 1 guard is load-bearing:
    // without it input/requestCount would be NaN in the percentile samples.
    const r = buildTokenReport([
      { at: "2026-12-04T09:00:00.000Z", agent: "gv-tester", feature: "F-055", phase: "test", input: 0, output: 0, requestCount: 0, maxRequestInput: 0, cachedInput: 0 },
    ]);
    expect(r.perRequest).toEqual({ present: false, agents: [] });
    // The turn still counts in the window/agents rollups (it has finite input).
    expect(r.window.turns).toBe(1);
    expect(r.agents).toEqual([{ agent: "gv-tester", phase: "test", turns: 1, avgInput: 0 }]);
  });

  it("tester probe: a legacy >2M turn lands in defects.overLine but never in perRequest (decomposition loses no defect)", () => {
    const r = buildTokenReport([
      { at: "2026-12-04T09:00:00.000Z", agent: "gv-pm", feature: "F-055", phase: "pm", input: 3_100_000, output: 10_000 },
      { at: "2026-12-04T10:00:00.000Z", agent: "gv-pm", feature: "F-055", phase: "pm", input: 2_200_000, output: 10_000, requestCount: 2, maxRequestInput: 1_500_000, cachedInput: 0 },
    ]);
    expect(r.defects.overLine.map((t) => t.input)).toEqual([3_100_000, 2_200_000]);
    expect(r.perRequest.agents).toEqual([
      {
        agent: "gv-pm",
        requests: 2,
        turns: 1,
        p50: 1_100_000,
        p95: 1_100_000,
        max: 1_500_000,
        overLine: [{ input: 2_200_000, requests: 2 }],
      },
    ]);
  });

  it("tester probe: cachedInput present on a window whose input sums to 0 renders a 0% hit rate, never NaN", () => {
    const r = buildTokenReport([
      { at: "2026-12-04T09:00:00.000Z", agent: "gv-tester", feature: "F-055", phase: "test", input: 0, output: 0, requestCount: 1, maxRequestInput: 0, cachedInput: 500 },
    ]);
    expect(r.cached).toEqual({ populated: true, total: 500, turns: 1, hitRatePct: 0 });
    expect(renderTokenReportSection(r).join("\n")).toContain(
      "- cachedInput (PROP-37): 0.00M cached-input token(s) on 1 turn(s) with the field — hit rate 0% of window input",
    );
  });
});

// --------------------------------------------------------------------
// F-070 (PROP-55 + PROP-50 + PROP-53 accounting half): replay-tax,
// nudge-premium, and cycle-accounting rollups. STAMPED is a fully-stamped
// window with two features' turns INTERLEAVED (the AC 3 attribution case);
// the committed FIXTURE above is legacy-shaped (no turnKind) and pins the
// tolerance lines. Hand-computed numbers, same oracle as above.
// --------------------------------------------------------------------
describe("replay-tax + nudge-premium + cycle accounting (F-070, PROP-55/50/53)", () => {
  const STAMPED = [
    { at: "2026-12-06T09:00:00.000Z", agent: "gv-builder", feature: "F-070", phase: "build", input: 2_000_000, output: 20_000, turnKind: "normal", durationMs: 60_000 },
    { at: "2026-12-06T10:00:00.000Z", agent: "gv-pm", feature: "F-069", phase: "pm", input: 800_000, output: 6_000, turnKind: "normal", durationMs: 15_000 },
    { at: "2026-12-06T11:00:00.000Z", agent: "gv-builder", feature: "F-070", phase: "build", input: 1_500_000, output: 10_000, turnKind: "retry", durationMs: 30_000 },
    { at: "2026-12-06T12:00:00.000Z", agent: "gv-pm", feature: "F-069", phase: "pm-nudge", input: 400_000, output: 2_000, turnKind: "nudge", durationMs: 8_000 },
    { at: "2026-12-06T13:00:00.000Z", agent: "gv-tester", feature: "F-070", phase: "test", input: 1_000_000, output: 8_000, turnKind: "normal", durationMs: 25_000 },
    { at: "2026-12-06T14:00:00.000Z", agent: "gv-builder", feature: "F-069", phase: "build", input: 3_100_000, output: 30_000, turnKind: "breaker-continuation", durationMs: 90_000 },
    { at: "2026-12-06T15:00:00.000Z", agent: "gv-tester", feature: "F-070", phase: "test-nudge", input: 1_200_000, output: 9_000, turnKind: "nudge", durationMs: 10_000 },
  ];

  it("replay tax: correct input/share/kind split on a fully-stamped window", () => {
    const r = buildTokenReport(STAMPED);
    // Non-normal: retry 1.5M, nudge 0.4M + 1.2M, breaker-continuation 3.1M.
    expect(r.replayTax).toEqual({
      present: true,
      input: 6_200_000,
      turns: 4,
      kinds: [
        { kind: "breaker-continuation", input: 3_100_000, turns: 1 },
        { kind: "nudge", input: 1_600_000, turns: 2 },
        { kind: "retry", input: 1_500_000, turns: 1 },
      ],
      unstamped: 0,
      sharePct: 62, // 6.2M of the 10.0M window
    });
  });

  it("replay tax: an all-normal window renders a 0% share, not unavailable", () => {
    const r = buildTokenReport([
      { at: "2026-12-06T09:00:00.000Z", agent: "gv-builder", feature: "F-070", phase: "build", input: 1_000_000, output: 1_000, turnKind: "normal" },
    ]);
    expect(r.replayTax).toEqual({
      present: true, input: 0, turns: 0, kinds: [], unstamped: 0, sharePct: 0,
    });
  });

  it("replay tax: a fully-legacy window is unavailable, never treated as normal (AC 2 legacy tolerance)", () => {
    const r = fixtureReport();
    // Treating the 15 unmarked turns as normal would understate the tax —
    // the present:false gate is what keeps the line honest.
    expect(r.replayTax).toEqual({
      present: false, input: 0, turns: 0, kinds: [], unstamped: 15, sharePct: 0,
    });
  });

  it("replay tax: a mixed window is unavailable too (stamped-only numbers would understate the share)", () => {
    const r = buildTokenReport([...STAMPED.slice(0, 2), { at: "2026-12-06T16:00:00.000Z", agent: "gv-pm", feature: "F-069", phase: "pm-nudge", input: 900_000, output: 2_000 }]);
    expect(r.replayTax.present).toBe(false);
    expect(r.replayTax.unstamped).toBe(1);
  });

  it("nudge premium: fires exactly on the >=-parent cases, with the ratio", () => {
    const r = buildTokenReport(STAMPED);
    expect(r.nudgePremium.nudgeTurns).toBe(2);
    // test-nudge 1.2M >= its test parent 1.0M (found across the interleaved
    // F-069 turns): fires. pm-nudge 0.4M < its pm parent 0.8M: does not.
    expect(r.nudgePremium.flagged).toEqual([
      {
        at: "2026-12-06T15:00:00.000Z",
        agent: "gv-tester",
        feature: "F-070",
        phase: "test-nudge",
        input: 1_200_000,
        basePhase: "test",
        phaseTurnAt: "2026-12-06T13:00:00.000Z",
        phaseTurnInput: 1_000_000,
        ratio: 1.2,
      },
    ]);
  });

  it("nudge premium: an exactly-equal nudge fires at ratio 1.00x (legacy window, phase-suffix identification)", () => {
    // The committed fixture's F-047 pm-nudge (0.8M) equals its pm turn (0.8M)
    // and carries no turnKind — the -nudge phase suffix is the identifier.
    const r = fixtureReport();
    expect(r.nudgePremium.nudgeTurns).toBe(3);
    expect(r.nudgePremium.flagged).toHaveLength(1);
    expect(r.nudgePremium.flagged[0]).toMatchObject({ feature: "F-047", phase: "pm-nudge", input: 800_000, phaseTurnInput: 800_000, ratio: 1 });
  });

  it("tester probe: a flagged nudge over a 0-input parent carries ratio null (never Infinity/NaN)", () => {
    const r = buildTokenReport([
      { at: "2026-12-06T09:00:00.000Z", agent: "gv-tester", feature: "F-070", phase: "test", input: 0, output: 0, turnKind: "normal" },
      { at: "2026-12-06T10:00:00.000Z", agent: "gv-tester", feature: "F-070", phase: "test-nudge", input: 500_000, output: 1_000, turnKind: "nudge" },
    ]);
    expect(r.nudgePremium.flagged).toHaveLength(1);
    expect(r.nudgePremium.flagged[0].ratio).toBeNull();
  });

  it("cycle accounting: interleaved turns attribute each turn to exactly one feature; nudges fold into their parent's feature (AC 3)", () => {
    const r = buildTokenReport(STAMPED);
    expect(r.cycleAccounting).toEqual([
      // F-070: build 2.0 + 1.5, test 1.0 + its 1.2M nudge folded in.
      { feature: "F-070", total: 5_700_000, phases: [{ phase: "build", input: 3_500_000 }, { phase: "test", input: 2_200_000 }] },
      // F-069: pm 0.8 + its 0.4M nudge folded in, build 3.1M (cycle-trio order).
      { feature: "F-069", total: 4_300_000, phases: [{ phase: "build", input: 3_100_000 }, { phase: "pm", input: 1_200_000 }] },
    ]);
    // Exactly-once counting: the per-feature totals partition the window.
    const sum = r.cycleAccounting.reduce((s, c) => s + c.total, 0);
    expect(sum).toBe(r.window.input);
  });

  it("cycle accounting: the legacy fixture folds its nudges the same way", () => {
    const r = fixtureReport();
    // F-045: build 1.5+1.8+1.9, test 0.9, pm 0.7 + its 0.65M nudge.
    expect(r.cycleAccounting[0]).toEqual({
      feature: "F-045",
      total: 7_450_000,
      phases: [{ phase: "build", input: 5_200_000 }, { phase: "test", input: 900_000 }, { phase: "pm", input: 1_350_000 }],
    });
    expect(r.cycleAccounting.map((c) => c.total)).toEqual([7_450_000, 6_350_000, 6_300_000, 300_000]);
    expect(r.cycleAccounting.reduce((s, c) => s + c.total, 0)).toBe(20_400_000);
  });

  it("rendered section: the three lines render correct numbers from the stamped window", () => {
    const text = renderTokenReportSection(buildTokenReport(STAMPED)).join("\n");
    expect(text).toContain(
      "- Replay tax (PROP-55, F-070): 62% of window input (6.20M of 10.00M) went to non-normal turn(s) — " +
        "breaker-continuation 3.10M (1 turn(s)), nudge 1.60M (2 turn(s)), retry 1.50M (1 turn(s)) — 4 of 7 turn(s)",
    );
    expect(text).toContain("- Nudge premium (PROP-50, F-070): 1 of 2 nudge turn(s) cost >= their parent turn's input:");
    expect(text).toContain(
      "  - 2026-12-06T15:00:00Z gv-tester/F-070 test-nudge 1.20M vs parent test 1.00M at 2026-12-06T13:00:00Z — 1.20x",
    );
    expect(text).toContain("- F-070: total 5.70M — build 3.50M, test 2.20M");
    expect(text).toContain("- F-069: total 4.30M — build 3.10M, pm 1.20M");
  });

  it("rendered section: the legacy fixture renders the unavailable replay tax while premium/cycle keep working", () => {
    const text = renderTokenReportSection(fixtureReport()).join("\n");
    expect(text).toContain(
      "- Replay tax (PROP-55, F-070): unavailable — 15 of 15 turn(s) in this window lack the F-070 turnKind stamp (legacy entries; a share would understate the tax)",
    );
    expect(text).toContain("- Nudge premium (PROP-50, F-070): 1 of 3 nudge turn(s) cost >= their parent turn's input:");
    expect(text).toContain(
      "  - 2026-12-03T12:30:00Z pm/F-047 pm-nudge 0.80M vs parent pm 0.80M at 2026-12-03T12:00:00Z — 1.00x",
    );
    expect(text).toContain("- F-045: total 7.45M — build 5.20M, test 0.90M, pm 1.35M");
    expect(text).toContain("- (repo): total 0.30M — optimize 0.30M");
  });

  it("rendered section: an all-below-parent window renders the none-firing line", () => {
    const r = buildTokenReport([
      { at: "2026-12-06T09:00:00.000Z", agent: "gv-pm", feature: "F-070", phase: "pm", input: 900_000, output: 1_000, turnKind: "normal" },
      { at: "2026-12-06T10:00:00.000Z", agent: "gv-pm", feature: "F-070", phase: "pm-nudge", input: 400_000, output: 1_000, turnKind: "nudge" },
    ]);
    expect(renderTokenReportSection(r).join("\n")).toContain(
      "- Nudge premium (PROP-50, F-070): none — all 1 nudge turn(s) cost < their parent turn's input",
    );
  });

  it("rendered section: an empty window renders the no-turns tolerance lines", () => {
    const text = renderTokenReportSection(buildTokenReport([])).join("\n");
    expect(text).toContain("- Replay tax (PROP-55, F-070): no turns in this window");
    expect(text).toContain("- Nudge premium (PROP-50, F-070): no nudge turns in this window");
    expect(text).toContain("- (no turns in window)");
  });

  it("rendered section: a ratio-null flag renders the parent-input-0 note, never Infinity", () => {
    const r = buildTokenReport([
      { at: "2026-12-06T09:00:00.000Z", agent: "gv-tester", feature: "F-070", phase: "test", input: 0, output: 0, turnKind: "normal" },
      { at: "2026-12-06T10:00:00.000Z", agent: "gv-tester", feature: "F-070", phase: "test-nudge", input: 500_000, output: 1_000, turnKind: "nudge" },
    ]);
    expect(renderTokenReportSection(r).join("\n")).toContain(
      "  - 2026-12-06T10:00:00Z gv-tester/F-070 test-nudge 0.50M vs parent test 0.00M at 2026-12-06T09:00:00Z — (parent input 0)",
    );
  });

  it("tester probe: the three F-070 blocks render after the defects block, the cycle list closing the section (order regression)", () => {
    // The report lane is read top-to-bottom each morning (§7.13); the builder's
    // tests pin each line's text but not the block ORDER — a future insertion
    // (or a paste mishap) could reorder the report without any toContain
    // noticing. toContain-based text pins above cover wording; this pins place.
    const lines = renderTokenReportSection(buildTokenReport(STAMPED));
    const idxOf = (prefix) => lines.findIndex((l) => l.startsWith(prefix));
    const idxDefects = idxOf("Defects (");
    const idxReplay = idxOf("- Replay tax (PROP-55, F-070):");
    const idxPremium = idxOf("- Nudge premium (PROP-50, F-070):");
    const idxCycleIntro = idxOf("Cycle accounting (PROP-53 accounting half, F-070;");
    const idxCycleLine = idxOf("- F-070: total");
    expect(idxDefects).toBeGreaterThanOrEqual(0);
    expect(idxReplay).toBeGreaterThan(idxDefects);
    expect(idxPremium).toBeGreaterThan(idxReplay);
    expect(idxCycleIntro).toBeGreaterThan(idxPremium);
    expect(idxCycleLine).toBeGreaterThan(idxCycleIntro);
  });
});
