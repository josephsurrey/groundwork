// F-044 (PROP-22): verdict-nudge turns continue the existing phase session.
//
// Covers the three deliverables that live in run.mjs:
//   * nudgeSessionId — the pure in-session-vs-fresh selection (both branches);
//   * getVerdict's nudge wiring — the phase session id reaches the nudge turn,
//     a breaker-fired session falls back to the fresh-session path;
//   * recordVerdictMiss — the state.json verdictMiss record with its fields
//     and its log line when a verdict file is missing.
//
// Everything stateful is injected via getVerdict/recordVerdictMiss's context
// (the getVerdict injection pattern used by test-verdict-extract.mjs and
// F-032's breakerReading) — no real state.json, queue, or token API is
// touched. Node environment by default (no jsdom pragma — the F-029 guard
// only scopes src/supabase suites; this suite touches no DOM).
import { describe, expect, it } from "vitest";

import { getVerdict, nudgeSessionId, recordVerdictMiss } from "./run.mjs";

const PM_VERDICT = {
  decision: "APPROVE",
  rationale: "ok",
  requiredChanges: [],
  nextStageOk: true,
  humanReviewNeeded: false,
  notes: "",
};

/** Context fixture: file always missing, nudge turn recorded, no breaker. */
function nudgeContext(overrides = {}) {
  const calls = { nudges: [], logs: [], saved: null, fixture: {} };
  const ctx = {
    config: { workspace: "ws-fixture" },
    log: (line) => calls.logs.push(line),
    readJsonIfExists: () => null,
    turn: async (agent, feature, prompt, sessionId, phase) => {
      calls.nudges.push({ agent, prompt: typeof prompt === "string" && prompt.length > 0, sessionId, phase });
      return { ok: true, sessionId: sessionId ?? "fresh-after-nudge", text: "" };
    },
    breakerReading: () => null,
    loadState: () => calls.fixture,
    saveState: (s) => {
      calls.saved = s;
    },
    ...overrides,
  };
  return { ctx, calls };
}

describe("nudgeSessionId — in-session vs fresh selection (F-044, PROP-22)", () => {
  it("continues the phase session when the breaker has not fired", () => {
    expect(nudgeSessionId("sess-phase", false)).toBe("sess-phase");
    expect(nudgeSessionId("sess-phase", undefined)).toBe("sess-phase");
  });

  it("falls back to the fresh-session nudge (null) when the breaker fired for that session", () => {
    expect(nudgeSessionId("sess-phase", true)).toBeNull();
  });

  it("falls back to a fresh session when no phase session id is known", () => {
    expect(nudgeSessionId(null, false)).toBeNull();
    expect(nudgeSessionId(undefined, false)).toBeNull();
  });
});

describe("getVerdict nudge wiring (F-044)", () => {
  it("the nudge turn receives the phase session id and the nudge phase label", async () => {
    const { ctx, calls } = nudgeContext({ sessionId: "sess-pm-phase" });
    const verdict = await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(verdict).toBeNull(); // fixture read stays empty after the nudge
    expect(calls.nudges).toHaveLength(1);
    expect(calls.nudges[0]).toMatchObject({
      agent: "pm",
      sessionId: "sess-pm-phase",
      phase: "pm-nudge",
      prompt: true,
    });
    expect(calls.logs.some((l) => l.includes("nudge continues session sess-pm-phase"))).toBe(true);
  });

  it("a breaker-fired session falls back to the fresh-session path (previousSessionId null)", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-deep",
      breakerReading: () => ({ input: 4_000_000, output: 10_000, limit: 1_000_000 }),
    });
    await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges).toHaveLength(1);
    expect(calls.nudges[0].sessionId).toBeNull();
    expect(calls.logs.some((l) => l.includes("nudge continues session"))).toBe(false);
  });

  it("a session under the role threshold is continued, not retired", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-shallow",
      breakerReading: () => ({ input: 900_000, output: 10_000, limit: 1_000_000 }),
    });
    await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges[0].sessionId).toBe("sess-shallow");
  });

  it("no nudge and no verdictMiss record when the verdict file is present", async () => {
    const { ctx, calls } = nudgeContext({ readJsonIfExists: () => PM_VERDICT });
    const verdict = await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(verdict).toEqual(PM_VERDICT);
    expect(calls.nudges).toHaveLength(0);
    expect(calls.saved).toBeNull();
    expect(calls.logs.some((l) => l.includes("verdictMiss"))).toBe(false);
  });
});

describe("recordVerdictMiss — state.json instrumentation (F-044)", () => {
  it("appends a verdictMiss record with the four listed fields when the verdict file is missing", async () => {
    const { ctx, calls } = nudgeContext({ sessionId: "sess-pm-phase" });
    await getVerdict("pm", { id: "F-044" }, "pm", "All reviewed. PM_VERDICT_WRITTEN", ctx);
    const records = calls.saved?.verdictMiss;
    expect(Array.isArray(records)).toBe(true);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      agent: "pm",
      feature: "F-044",
      endMarkerInFinalMessage: true,
      extractAttempted: true, // F-027 extraction ran (final message present) but found no verdict
    });
    expect(typeof records[0].at).toBe("string"); // timestamp, like every other state record
    // The log line appears (AC 2).
    expect(
      calls.logs.some((l) => l.includes("verdictMiss (pm/F-044)") && l.includes("endMarker=true") && l.includes("extractAttempted=true")),
    ).toBe(true);
  });

  it("extractAttempted is false when no final message was available", async () => {
    const { ctx, calls } = nudgeContext({});
    await getVerdict("pm", { id: "F-044" }, "pm", null, ctx);
    expect(calls.saved.verdictMiss[0]).toMatchObject({
      agent: "pm",
      feature: "F-044",
      endMarkerInFinalMessage: false,
      extractAttempted: false,
    });
  });

  it("the end-marker check is kind-aware (TEST_REPORT_WRITTEN for test verdicts)", async () => {
    const { ctx, calls } = nudgeContext({});
    await getVerdict("tester", { id: "F-044" }, "test", "Gates green. TEST_REPORT_WRITTEN", ctx);
    expect(calls.saved.verdictMiss[0]).toMatchObject({
      agent: "tester",
      feature: "F-044",
      endMarkerInFinalMessage: true,
      extractAttempted: true,
    });
  });

  it("appends to existing verdictMiss records instead of replacing them", () => {
    const fixture = { verdictMiss: [{ at: "earlier", agent: "pm", feature: "F-001", endMarkerInFinalMessage: false, extractAttempted: false }] };
    const saved = [];
    recordVerdictMiss(
      "pm",
      "F-044",
      { endMarkerInFinalMessage: false, extractAttempted: false },
      { loadState: () => fixture, saveState: (s) => saved.push(s), log: () => {} },
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].verdictMiss).toHaveLength(2);
    expect(saved[0].verdictMiss[0].feature).toBe("F-001");
    expect(saved[0].verdictMiss[1].feature).toBe("F-044");
  });
});
