// F-057 (PROP-36): the PM ratification loop cap (N=4) + disk verdict-draft
// checkpoint.
//
// Covers the three deliverables that live in run.mjs/prompts.mjs:
//   * consecutiveVerdictTurns — the pure per-feature+phase counter over
//     tokenLog (family = the verdict kind plus its nudges);
//   * getVerdict's cap wiring — 3 consecutive same-phase turns continue to
//     the nudge, 4 park via the existing parked-incident machinery
//     (state.halted.parkedUntil + a review note), never a new mechanism;
//   * nudgeVerdict's draft-file instruction — present from the 2nd turn of a
//     multi-turn ratification on, referencing the feature's
//     verdict-draft.md path;
//   * the draft file is never parsed — no code path reads it (asserted by
//     absence, behaviorally and on the source).
//
// Everything stateful is injected via getVerdict's context (the getVerdict
// injection pattern used by run-verdict-nudge.test.mjs) — no real
// state.json, queue, or token API is touched.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { consecutiveVerdictTurns, getVerdict, VERDICT_LOOP_PARK_TURNS } from "./run.mjs";
import { nudgeVerdict } from "./lib/prompts.mjs";

const tokenTurn = (feature, phase) => ({ at: "2026-12-04T10:00:00.000Z", agent: "pm", feature, phase, input: 1, output: 1 });

/** Context fixture: verdict file always missing, nudge/park recorded, no breaker. */
function nudgeContext(overrides = {}) {
  const calls = { nudges: [], logs: [], saved: null, notes: [], reads: [] };
  const ctx = {
    config: { workspace: "ws-fixture" },
    log: (line) => calls.logs.push(line),
    readJsonIfExists: (p) => {
      calls.reads.push(String(p));
      return null;
    },
    turn: async (agent, feature, prompt, sessionId, phase) => {
      calls.nudges.push({ agent, prompt, sessionId, phase });
      return { ok: true, sessionId: sessionId ?? "fresh-after-nudge", text: "" };
    },
    breakerReading: () => null,
    loadState: () => calls.fixture ?? {},
    saveState: (s) => {
      calls.saved = s;
    },
    writeReviewNote: (kind, title, body) => calls.notes.push({ kind, title, body }),
    ...overrides,
  };
  return { ctx, calls };
}

describe("consecutiveVerdictTurns — the per-feature+phase counter (F-057)", () => {
  it("counts the trailing run across the verdict kind's family (pm + pm-nudge)", () => {
    const log = [tokenTurn("F-045", "pm"), tokenTurn("F-045", "pm-nudge"), tokenTurn("F-045", "pm-nudge")];
    expect(consecutiveVerdictTurns(log, "F-045", "pm")).toBe(3);
  });

  it("an intervening turn of another phase breaks the run — the landed-verdict reset", () => {
    // A landed verdict always produces a turn of another phase for the
    // feature (rework build/test turns) or ends the flow, so the broken run
    // IS the reset: only the trailing run counts.
    const log = [
      tokenTurn("F-045", "pm"),
      tokenTurn("F-045", "pm-nudge"),
      tokenTurn("F-045", "build"),
      tokenTurn("F-045", "pm"),
    ];
    expect(consecutiveVerdictTurns(log, "F-045", "pm")).toBe(1);
  });

  it("another feature's turns and other verdict kinds do not count", () => {
    const log = [tokenTurn("F-044", "pm"), tokenTurn("F-045", "test"), tokenTurn("F-045", "pm-nudge")];
    expect(consecutiveVerdictTurns(log, "F-045", "pm")).toBe(1);
    expect(consecutiveVerdictTurns(log, "F-044", "pm")).toBe(0); // trailing run belongs to F-045
    expect(consecutiveVerdictTurns(log, "F-045", "test")).toBe(0); // the trailing F-045 turns are pm-family
    const testFlow = [tokenTurn("F-044", "pm"), tokenTurn("F-045", "pm"), tokenTurn("F-045", "test-nudge")];
    expect(consecutiveVerdictTurns(testFlow, "F-045", "test")).toBe(1); // the test family is test + test-nudge
  });

  it("an empty or missing tokenLog counts zero", () => {
    expect(consecutiveVerdictTurns([], "F-045", "pm")).toBe(0);
    expect(consecutiveVerdictTurns(undefined, "F-045", "pm")).toBe(0);
  });

  it("N=4 — the cap constant keeps the PROP-36 rationale (2-turn non-storm maximum, 2× headroom)", () => {
    expect(VERDICT_LOOP_PARK_TURNS).toBe(4);
  });
});

describe("getVerdict cap wiring — 3 continue, 4 park (F-057, AC 1)", () => {
  it("3 consecutive same-phase turns still continue to the nudge", async () => {
    const { ctx, calls } = nudgeContext({
      // overrides.loadState is applied after the fixture default, so supply the log via the fixture
    });
    calls.fixture = { tokenLog: [tokenTurn("F-057", "pm"), tokenTurn("F-057", "pm-nudge"), tokenTurn("F-057", "pm-nudge")] };
    const verdict = await getVerdict("pm", { id: "F-057" }, "pm", "Working on it. PM_VERDICT_WRITTEN", ctx);
    expect(verdict).toBeNull(); // the fixture read stays empty after the nudge
    expect(calls.nudges).toHaveLength(1); // continued, not parked
    expect(calls.saved?.halted).toBeUndefined(); // no park record
    expect(calls.notes).toHaveLength(0);
  });

  it("4 consecutive same-phase turns park instead of re-nudging — the existing parked-incident record", async () => {
    const { ctx, calls } = nudgeContext({});
    calls.fixture = {
      tokenLog: [
        tokenTurn("F-057", "pm"),
        tokenTurn("F-057", "pm-nudge"),
        tokenTurn("F-057", "pm-nudge"),
        tokenTurn("F-057", "pm-nudge"),
      ],
    };
    const verdict = await getVerdict("pm", { id: "F-057" }, "pm", "Still working. PM_VERDICT_WRITTEN", ctx);
    expect(verdict).toBeNull();
    expect(calls.nudges).toHaveLength(0); // no re-nudge
    // The park call/record rides the existing machinery: state.halted with
    // parkedUntil (the quota park / ladder field shape) — not a new mechanism.
    const halted = calls.saved?.halted;
    expect(halted?.kind).toBe("verdict-loop");
    expect(halted?.parkedUntil).toBeTruthy();
    const parkMs = Date.parse(halted.parkedUntil) - Date.now();
    expect(parkMs).toBeGreaterThan(30 * 60_000); // ~1h default park, loose bounds
    expect(parkMs).toBeLessThan(2 * 60 * 60_000);
    expect(calls.notes).toHaveLength(1);
    expect(calls.notes[0].kind).toBe("verdict-loop");
    expect(calls.notes[0].body).toContain("verdict-draft.md");
    expect(calls.logs.some((l) => l.includes("parked (F-057, PROP-36)"))).toBe(true);
  });

  it("the test-kind flow parks the same way (the cap is per-verdict, not pm-only)", async () => {
    const { ctx, calls } = nudgeContext({});
    calls.fixture = { tokenLog: [tokenTurn("F-057", "test"), tokenTurn("F-057", "test-nudge"), tokenTurn("F-057", "test-nudge"), tokenTurn("F-057", "test-nudge")] };
    await getVerdict("tester", { id: "F-057" }, "test", "Gates green. TEST_REPORT_WRITTEN", ctx);
    expect(calls.nudges).toHaveLength(0);
    expect(calls.saved?.halted?.kind).toBe("verdict-loop");
  });
});

describe("nudgeVerdict draft-file instruction (F-057, AC 2)", () => {
  const cfg = { workspace: "ws" };
  const feature = { id: "F-057" };
  const file = "ws\\features\\F-057\\pm-verdict.json";

  it("a 2nd-turn ratification nudge instructs gv-pm to write per-flag partial dispositions to the feature's verdict-draft.md", () => {
    const prompt = nudgeVerdict(cfg, feature, "pm", file, "{}", 2);
    expect(prompt).toContain("verdict-draft.md");
    expect(prompt).toContain("ws\\features\\F-057\\verdict-draft.md");
    expect(prompt).toContain("partial dispositions");
    expect(prompt).toContain("PM_VERDICT_WRITTEN"); // the verdict file stays the deliverable
  });

  it("a 1st-turn nudge carries no draft instruction", () => {
    const prompt = nudgeVerdict(cfg, feature, "pm", file, "{}", 1);
    expect(prompt).not.toContain("verdict-draft");
  });

  it("subsequent nudges reference the same path to resume from", () => {
    for (const turn of [3, 4, 5]) {
      const prompt = nudgeVerdict(cfg, feature, "pm", file, "{}", turn);
      expect(prompt).toContain("ws\\features\\F-057\\verdict-draft.md");
      expect(prompt).toContain("update it and resume from it");
    }
  });

  it("the draft instruction is scoped to ratifications (gv-pm), not test nudges", () => {
    const prompt = nudgeVerdict(cfg, feature, "test", "ws\\features\\F-057\\test-verdict.json", "{}", 3);
    expect(prompt).not.toContain("verdict-draft");
    expect(prompt).toContain("TEST_REPORT_WRITTEN");
  });

  it("the first nudge getVerdict generates (flow turn 2) carries the draft instruction", async () => {
    const { ctx, calls } = nudgeContext({});
    calls.fixture = { tokenLog: [tokenTurn("F-057", "pm")] };
    await getVerdict("pm", { id: "F-057" }, "pm", "msg. PM_VERDICT_WRITTEN", ctx);
    expect(calls.nudges).toHaveLength(1);
    expect(calls.nudges[0].prompt).toContain("ws-fixture\\features\\F-057\\verdict-draft.md");
  });
});

describe("the draft file is never parsed (F-057, AC 3)", () => {
  it("getVerdict's only verdict input is the F-027 verdict file — the draft is never read", async () => {
    // Park path (4-run) and nudge path (3-run): record every path any read
    // helper touches; none may be the draft.
    for (const priorTurns of [3, 4]) {
      const { ctx, calls } = nudgeContext({});
      calls.fixture = { tokenLog: Array.from({ length: priorTurns }, (_, i) => tokenTurn("F-057", i === 0 ? "pm" : "pm-nudge")) };
      await getVerdict("pm", { id: "F-057" }, "pm", "msg. PM_VERDICT_WRITTEN", ctx);
      expect(calls.reads.length).toBeGreaterThan(0);
      expect(calls.reads.every((p) => p.endsWith("pm-verdict.json"))).toBe(true);
      expect(calls.reads.some((p) => p.includes("verdict-draft"))).toBe(false);
    }
  });

  it("no source line that mentions verdict-draft calls a read helper", () => {
    for (const src of ["./run.mjs", "./lib/prompts.mjs"]) {
      const text = readFileSync(fileURLToPath(new URL(src, import.meta.url)), "utf8");
      const lines = text.split("\n").filter((l) => l.includes("verdict-draft"));
      expect(lines.length).toBeGreaterThan(0); // the write-side references exist
      for (const line of lines) {
        expect(line).not.toMatch(/readJsonIfExists|readFileIfExists|existsSync/);
      }
    }
  });
});
