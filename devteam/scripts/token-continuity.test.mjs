// F-069 (PROP-47 + PROP-48): tokenLog/session instrumentation integrity.
//
// Pins the no-rewind tokenLog sidecar and the phase-start session resets:
//   * phaseStartSession (run.mjs) — a phase start ALWAYS resolves
//     previousSessionId ?? null; the sessions[key] fallback is gone
//     (PROP-48: it handed a phase a previous phase's session id, so
//     fresh-per-phase never held and turns re-paid full context), while the
//     explicit in-session continuation (the F-044 nudge) survives.
//   * recordTurnTokens (run.mjs) — the append-only sidecar keeps both
//     writers' turns under an interleaved read-modify-write (nothing
//     recorded is ever lost; the state.json window can rewind, the sidecar
//     cannot), the cumulative totals only ever grow, sessionContinuity is
//     stamped when the caller knows it and stays absent when it does not,
//     a throwing sidecar never breaks the state.json recording, and legacy
//     tokenLog entries keep rolling up unbroken.
// Injectable context follows the breakerReading pattern, so nothing here
// spawns the real opencode API or touches state.json / the sidecar file.
import { describe, expect, it } from "vitest";

import { buildTokenReport } from "./lib/token-report.mjs";
import { phaseStartSession, recordTurnTokens } from "./run.mjs";

/** An in-memory tokenLog.jsonl: append-only, shared between "writers". */
function sidecarFile() {
  const lines = [];
  return {
    lines,
    appendTokenLog: (line) => lines.push(line),
  };
}

function harness(state, usage, file) {
  const saved = [];
  const notes = [];
  return {
    saved,
    notes,
    context: {
      sessionTokens: () => usage,
      loadState: () => state,
      saveState: (s) => saved.push(s),
      appendTokenLog: file.appendTokenLog,
      writeReviewNote: (title, message, detail) => notes.push({ title, message, detail }),
      log: () => {},
    },
  };
}

const LEGACY_TURN = {
  at: "2026-12-05T09:00:00.000Z",
  agent: "gv-planner",
  feature: "F-068",
  phase: "spec",
  input: 1_000_000,
  output: 5_000,
};

describe("phaseStartSession (F-069, PROP-48)", () => {
  it("a phase start resolves to null — the sessions[key] fallback is gone, so fresh-per-phase holds again", () => {
    expect(phaseStartSession(null)).toBe(null);
    expect(phaseStartSession(undefined)).toBe(null);
  });

  it("the explicit in-session continuation (the F-044 nudge path) still resolves to the existing session", () => {
    expect(phaseStartSession("ses_live")).toBe("ses_live");
    expect(phaseStartSession("ses_retest")).toBe("ses_retest");
  });
});

describe("recordTurnTokens sidecar (F-069, PROP-47)", () => {
  const USAGE = { input: 1_000_000, output: 4_000, reasoning: 0 };

  it("AC 1: two interleaved writers never lose an already-recorded turn — the state.json window rewinds, the sidecar does not", () => {
    const file = sidecarFile();
    // Writer A and writer B both load the same state.json copy before either
    // saves (the interleaving) and each records its own turn; last writer
    // wins the state.json window — exactly the rewind PROP-47 records.
    const stateA = { tokenLog: [LEGACY_TURN] };
    const stateB = { tokenLog: [LEGACY_TURN] };
    const a = harness(stateA, USAGE, file);
    const b = harness(stateB, USAGE, file);
    recordTurnTokens("gv-builder", "F-069", "build", "ses_a", a.context);
    recordTurnTokens("gv-tester", "F-069", "test", "ses_b", b.context);

    // The state.json window: B's save clobbered A's entry (the defect the
    // sidecar exists for) — the simulation pins the hazard it survives.
    expect(b.saved[0].tokenLog.some((e) => e.phase === "build")).toBe(false);
    // The sidecar: both turns landed — nothing recorded is ever lost.
    expect(file.lines).toHaveLength(2);
    expect(file.lines.map((l) => l.phase)).toEqual(["build", "test"]);
    expect(file.lines[0].agent).toBe("gv-builder");
    expect(file.lines[1].agent).toBe("gv-tester");
  });

  it("AC 1: an already-recorded turn survives a later interleaved write that rewinds the state.json window", () => {
    const file = sidecarFile();
    const first = harness({ tokenLog: [LEGACY_TURN] }, USAGE, file);
    recordTurnTokens("gv-builder", "F-069", "build", "ses_1", first.context);
    const recorded = file.lines.at(-1);
    // A second writer whose state.json copy predates the first write (the
    // interleaving) still cannot un-record the first turn.
    const second = harness({ tokenLog: [LEGACY_TURN] }, { input: 2_000_000, output: 9_000, reasoning: 0 }, file);
    recordTurnTokens("gv-builder", "F-069", "build", "ses_2", second.context);
    expect(file.lines).toHaveLength(2);
    expect(file.lines[0]).toBe(recorded);
    expect(file.lines[1].input).toBe(2_000_000);
    // Cumulative totals over the full scan only grew (1M + 2M input).
    expect(file.lines.reduce((sum, l) => sum + l.input, 0)).toBe(3_000_000);
  });

  it("AC 1: the monotonic invariant holds — property-style, N sequential writes keep the totals non-decreasing and exact", () => {
    const file = sidecarFile();
    for (let i = 0; i < 30; i++) {
      const { context } = harness({ tokenLog: [] }, { input: 10_000 + i, output: 1_000, reasoning: 0 }, file);
      recordTurnTokens("gv-builder", "F-069", "build", `ses_${i}`, context);
    }
    expect(file.lines).toHaveLength(30);
    // Every line is self-contained in the state.json entry shape, so a
    // rollup can reconstruct any window from the file alone.
    let prevIn = 0;
    let prevOut = 0;
    for (const [i, line] of file.lines.entries()) {
      expect(line.agent).toBe("gv-builder");
      expect(line.feature).toBe("F-069");
      expect(line.phase).toBe("build");
      expect(typeof line.at).toBe("string");
      expect(line.input).toBe(10_000 + i);
      expect(line.input).toBeGreaterThanOrEqual(prevIn);
      expect(line.output).toBeGreaterThanOrEqual(prevOut);
      prevIn = line.input;
      prevOut = line.output;
    }
    // The file never shrinks: the scan totals are the exact sums.
    expect(file.lines.reduce((sum, l) => sum + l.input, 0)).toBe(30 * 10_000 + (0 + 29) * 30 / 2);
    expect(file.lines.reduce((sum, l) => sum + l.output, 0)).toBe(30_000);
  });

  it("a throwing sidecar never breaks the state.json recording (best-effort)", () => {
    const saved = [];
    const notes = [];
    const context = {
      sessionTokens: () => USAGE,
      loadState: () => ({ tokenLog: [LEGACY_TURN] }),
      saveState: (s) => saved.push(s),
      appendTokenLog: () => {
        throw new Error("disk full");
      },
      writeReviewNote: (title) => notes.push(title),
      log: () => {},
    };
    recordTurnTokens("gv-builder", "F-069", "build", "ses_x", context);
    expect(saved).toHaveLength(1);
    expect(saved[0].tokenLog).toHaveLength(2);
    expect(notes).toEqual([]); // below the 2.5M heavy threshold: recording only
  });

  it("AC 2: sessionContinuity is stamped when the caller knows it — fresh and continued", () => {
    const file = sidecarFile();
    const fresh = harness({ tokenLog: [] }, USAGE, file);
    recordTurnTokens("gv-builder", "F-069", "build", "ses_fresh", { ...fresh.context, sessionContinuity: "fresh" });
    expect(fresh.saved[0].tokenLog.at(-1).sessionContinuity).toBe("fresh");
    expect(file.lines.at(-1).sessionContinuity).toBe("fresh");

    // A nudge turn records exactly what turn() resolved: the F-044
    // in-session continuation (previousSessionId non-null) — "continued".
    const continued = harness({ tokenLog: [] }, USAGE, file);
    recordTurnTokens("gv-pm", "F-069", "pm-nudge", "ses_cont", { ...continued.context, sessionContinuity: "continued" });
    expect(continued.saved[0].tokenLog.at(-1).sessionContinuity).toBe("continued");
    expect(file.lines.at(-1).sessionContinuity).toBe("continued");
  });

  it("an unknown continuity is never recorded as fresh — the field stays absent (legacy-tolerant shape)", () => {
    const file = sidecarFile();
    const { saved, context } = harness({ tokenLog: [] }, USAGE, file);
    recordTurnTokens("gv-tester", "F-069", "test", "ses_y", context);
    const entry = saved[0].tokenLog.at(-1);
    expect(entry.sessionContinuity).toBeUndefined();
    expect(file.lines.at(-1).sessionContinuity).toBeUndefined();
    // The rest of the record is intact.
    expect(entry).toMatchObject({ agent: "gv-tester", feature: "F-069", phase: "test", input: 1_000_000 });
  });

  it("AC 3: legacy tokenLog entries (no sessionContinuity) keep rolling up unbroken, mixed with new entries", () => {
    const file = sidecarFile();
    const legacyEntries = Array.from({ length: 50 }, (_, i) => ({
      at: `2026-12-05T0${Math.floor(i / 10)}:${i % 10}:00.000Z`,
      agent: "gv-tester",
      feature: "F-052",
      phase: "test",
      input: 100_000 + i,
      output: 1_000,
    }));
    const state = { tokenLog: legacyEntries };
    const { saved, context } = harness(state, USAGE, file);
    recordTurnTokens("gv-tester", "F-069", "test", "ses_z", context);
    // Legacy state + a missing sidecar: recording works, the file starts.
    expect(file.lines).toHaveLength(1);
    // The capped window held (oldest legacy entry dropped, none broken).
    const log = saved[0].tokenLog;
    expect(log).toHaveLength(50);
    expect(log[0].input).toBe(100_001);
    expect(log.slice(0, 49).every((e) => e.sessionContinuity === undefined)).toBe(true);
    // The caller passed no continuity here (an unknown-continuity caller is
    // legacy-tolerant too) — the new entry records with the field absent.
    expect(log.at(-1).sessionContinuity).toBeUndefined();
    // The rollup over the mixed window: legacy entries and the new entry
    // sum together, no error, the new field ignored.
    const report = buildTokenReport(log, { thresholds: { tester: 3_000_000 } });
    expect(report.window.turns).toBe(50);
    expect(report.window.input).toBe(log.reduce((sum, e) => sum + e.input, 0));
    // Nothing in this window crosses the standing 2M line or the tester
    // breaker threshold (max entry 1.0M) — the rollup reads the window, not
    // the new field, and legacy entries are neither skipped nor mis-summed.
    expect(report.defects.overLine).toHaveLength(0);
    expect(report.defects.thresholdNoBreaker).toHaveLength(0);
  });
});
