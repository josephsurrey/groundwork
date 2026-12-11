// F-044 tester additions (PROP-22) — the seams gv-tester found unpinned after
// reviewing the builder's run-verdict-nudge.test.mjs:
//
//   * recordVerdictMiss robustness: the bounded-100 growth, the best-effort
//     failure path (saveState throws → logged, no crash, nudge still runs),
//     flag-less calls, and the endMarker=false + extractAttempted=true
//     combination — the actual observed 10/10 pm miss pattern (message
//     present, end marker absent, extraction found nothing).
//   * the REAL default wiring: the builder's suite mocks breakerReading, so a
//     signature/shape mismatch between getVerdict's call and the real
//     breakerReading would pass every test and break in production. These
//     tests drive the real breakerReading + breakerFiredForSession through
//     getVerdict with only the established F-032 injections
//     (context.sessionTokens / context.loadState / context.config).
//   * the positive recovery path: the nudge writes the verdict and getVerdict
//     returns it (the builder's suite only pins the still-missing → null path).
//
// Everything stateful is injected via the getVerdict injection pattern — no
// real state.json, queue, or token API is touched. Node environment by
// default (no jsdom pragma; no DOM here).
import { describe, expect, it } from "vitest";

import { getVerdict, recordVerdictMiss } from "./run.mjs";

const PM_VERDICT = {
  decision: "APPROVE",
  rationale: "ok",
  requiredChanges: [],
  nextStageOk: true,
  humanReviewNeeded: false,
  notes: "",
};

const PM_CONFIG = { workspace: "ws-fixture", sessionInputBreaker: { pm: 1_000_000, builder: 3_000_000, tester: 3_000_000 } };

/** Context fixture: file always missing, nudge recorded, no breaker reading. */
function nudgeContext(overrides = {}) {
  const calls = { nudges: [], logs: [], saved: null, reads: 0 };
  const ctx = {
    config: PM_CONFIG,
    log: (line) => calls.logs.push(line),
    readJsonIfExists: () => {
      calls.reads++;
      return null;
    },
    turn: async (agent, feature, prompt, sessionId, phase) => {
      calls.nudges.push({ agent, prompt: typeof prompt === "string" && prompt.length > 0, sessionId, phase });
      return { ok: true, sessionId: sessionId ?? "fresh-after-nudge", text: "" };
    },
    loadState: () => calls.fixture ?? {},
    saveState: (s) => {
      calls.saved = s;
    },
    ...overrides,
  };
  return { ctx, calls };
}

describe("verdictMiss record robustness (gv-tester, F-044)", () => {
  it("the verdictMiss array is bounded at 100 — oldest records drop off the front", () => {
    const fixture = {
      verdictMiss: Array.from({ length: 105 }, (_, i) => ({
        at: `t${i}`,
        agent: "pm",
        feature: `F-${String(i + 1).padStart(3, "0")}`,
        endMarkerInFinalMessage: false,
        extractAttempted: false,
      })),
    };
    const saved = [];
    recordVerdictMiss(
      "pm",
      "F-044",
      { endMarkerInFinalMessage: true, extractAttempted: true },
      { loadState: () => fixture, saveState: (s) => saved.push(s), log: () => {} },
    );
    expect(saved).toHaveLength(1);
    const records = saved[0].verdictMiss;
    expect(records).toHaveLength(100); // 105 existing → last 99 kept + the new one
    expect(records[0].feature).toBe("F-007"); // the six oldest (F-001..F-006) dropped
    expect(records[0].at).toBe("t6");
    expect(records[records.length - 1].feature).toBe("F-044"); // newest appended last
    expect(records[records.length - 2].feature).toBe("F-105"); // nothing else lost
  });

  it("a saveState failure is caught and logged — the record is best-effort, not fatal", () => {
    const logs = [];
    const record = recordVerdictMiss(
      "pm",
      "F-044",
      { endMarkerInFinalMessage: false, extractAttempted: false },
      {
        loadState: () => ({}),
        saveState: () => {
          throw new Error("disk full");
        },
        log: (l) => logs.push(l),
      },
    );
    expect(record.endMarkerInFinalMessage).toBe(false);
    expect(logs.some((l) => l.includes("verdictMiss: failed to record") && l.includes("disk full"))).toBe(true);
    // The summary line is still logged after the failure (the miss is reported either way).
    expect(logs.some((l) => l.includes("verdictMiss (pm/F-044)"))).toBe(true);
  });

  it("a saveState failure does not prevent the nudge from running", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-pm-phase",
      saveState: () => {
        throw new Error("disk full");
      },
    });
    const verdict = await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(verdict).toBeNull();
    expect(calls.nudges).toHaveLength(1); // the miss was still nudged
    expect(calls.nudges[0].sessionId).toBe("sess-pm-phase");
  });

  it("missing flags object records both booleans as false without crashing", () => {
    const saved = [];
    const record = recordVerdictMiss("pm", "F-044", undefined, {
      loadState: () => ({}),
      saveState: (s) => saved.push(s),
      log: () => {},
    });
    expect(record.endMarkerInFinalMessage).toBe(false);
    expect(record.extractAttempted).toBe(false);
    expect(saved[0].verdictMiss).toHaveLength(1);
  });

  it("the real observed 10/10 pm miss pattern: message present, marker absent, extraction ran and found nothing", async () => {
    const { ctx, calls } = nudgeContext({});
    await getVerdict("pm", { id: "F-044" }, "pm", "Review finished, verdict summary in prose only.", ctx);
    expect(calls.nudges).toHaveLength(1);
    expect(calls.saved.verdictMiss[0]).toMatchObject({
      agent: "pm",
      feature: "F-044",
      endMarkerInFinalMessage: false,
      extractAttempted: true, // a final message existed, so F-027 extraction was attempted
    });
    expect(calls.logs.some((l) => l.includes("endMarker=false") && l.includes("extractAttempted=true"))).toBe(true);
  });
});

describe("real default wiring — breakerReading (not injected) through getVerdict (gv-tester, F-044)", () => {
  it("over-threshold sessionTokens → the real breakerReading fires → fresh-session nudge", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-deep",
      sessionTokens: () => ({ input: 4_000_000, output: 10_000 }),
    });
    await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges[0].sessionId).toBeNull();
    expect(calls.logs.some((l) => l.includes("nudge continues session"))).toBe(false);
  });

  it("under-threshold sessionTokens → the real breakerReading clears → in-session nudge", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-shallow",
      sessionTokens: () => ({ input: 900_000, output: 10_000 }),
    });
    await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges[0].sessionId).toBe("sess-shallow");
    expect(calls.logs.some((l) => l.includes("nudge continues session sess-shallow"))).toBe(true);
  });

  it("the tokSeen fallback (session API returns null) still fires the breaker", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-via-tokseen",
      sessionTokens: () => null,
      loadState: () => ({ tokSeen: { "sess-via-tokseen": { input: 2_000_000, output: 5_000 } } }),
    });
    await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges[0].sessionId).toBeNull();
  });

  it("no reading at all (no tokens, no tokSeen) does NOT force fresh — the session continues", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-untracked",
      sessionTokens: () => null,
      loadState: () => ({}),
    });
    await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges[0].sessionId).toBe("sess-untracked");
  });

  it("a role without a breaker threshold (planner) is never breaker-fired", async () => {
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-planner",
      sessionTokens: () => ({ input: 99_000_000, output: 10_000 }),
    });
    await getVerdict("planner", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges[0].sessionId).toBe("sess-planner");
  });
});

describe("positive recovery path (gv-tester, F-044)", () => {
  it("the nudge writes the verdict and getVerdict returns it (in-session)", async () => {
    const reads = [null, PM_VERDICT]; // first read (pre-nudge) misses, post-nudge read finds it
    const { ctx, calls } = nudgeContext({
      sessionId: "sess-pm-phase",
      readJsonIfExists: () => reads.length ? reads.shift() : PM_VERDICT,
    });
    const verdict = await getVerdict("pm", { id: "F-044" }, "pm", "Done. PM_VERDICT_WRITTEN", ctx);
    expect(verdict).toEqual(PM_VERDICT);
    expect(calls.nudges).toHaveLength(1);
    expect(calls.nudges[0]).toMatchObject({ agent: "pm", sessionId: "sess-pm-phase", phase: "pm-nudge" });
    // Exactly one miss record despite the eventual recovery — the miss happened.
    expect(calls.saved.verdictMiss).toHaveLength(1);
  });
});
