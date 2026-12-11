// F-057 (PROP-36) — gv-tester adversarial pins, complementing
// run-verdict-loop-cap.test.mjs (the builder's file). Four angles the builder's
// suite does not cover:
//
//   1. The LIVE loop's actual firing point. In the real retry loop each
//      verdict-missing cycle adds TWO family turns (the feature's phase turn
//      re-runs, then the nudge), so getVerdict's `prior` only ever lands on
//      odd counts there: 1 → nudge(turn 2), 3 → nudge(turn 4), 5 → park
//      instead of a 3rd nudge (5 turns total — matches the build report's
//      interpretation note and the spec's "exceeds N=4" wording; the AC's
//      function-level "4 → park" boundary is pinned by the builder's file).
//   2. config.verdictLoopParkMs — the park duration must follow the config
//      knob, not just the 1h default.
//   3. Deliverable 2 ("runFeature keeps the park"): runFeature is
//      module-private, so the two verdict-missing halt sites are pinned at
//      source level (F-044/F-054 colocated-pin convention): every
//      "verdict-missing" halt must be guarded by `!loadState().halted` so a
//      fresh halt can never clobber the cap's parkedUntil.
//   4. Real-I/O sandbox: with GV_DEVTEAM_CONFIG pointed at a temp config, the
//      park path writes a REAL state.json and a REAL review-note file (only
//      `turn` is stubbed) — the parked-incident record survives
//      writeJsonAtomic/loadState round-trips, and the orchestrator neither
//      creates nor reads verdict-draft.md (AC 3 at the filesystem level).
//
// Import-safety: run.mjs only runs main() when executed directly (its own
// bottom guard), so importing it here with a sandboxed config is safe. The
// sandbox config is set via GV_DEVTEAM_CONFIG BEFORE the dynamic import (the
// module reads it once at import time); the env var is removed in afterAll.
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RUN_MJS = fileURLToPath(new URL("./run.mjs", import.meta.url));

// ---------------------------------------------------------------------------
// Real-I/O sandbox (set up before the dynamic import below)
// ---------------------------------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), "gv-f057-io-"));
const sandboxWorkspace = join(sandbox, "workspace");
const sandboxState = join(sandbox, "state");
mkdirSync(sandboxWorkspace, { recursive: true });
mkdirSync(sandboxState, { recursive: true });
writeFileSync(
  join(sandbox, "config.json"),
  JSON.stringify({ workspace: sandboxWorkspace, state: sandboxState }),
  "utf8",
);
process.env.GV_DEVTEAM_CONFIG = join(sandbox, "config.json");

const { getVerdict } = await import("./run.mjs");

afterAll(() => {
  delete process.env.GV_DEVTEAM_CONFIG;
  rmSync(sandbox, { recursive: true, force: true });
});

const tokenTurn = (feature, phase) => ({
  at: "2026-12-04T10:00:00.000Z",
  agent: "pm",
  feature,
  phase,
  input: 1,
  output: 1,
});

/** Injection-pattern context fixture (same shape as the builder's file). */
function nudgeContext(overrides = {}) {
  const calls = { nudges: [], logs: [], saved: null, notes: [] };
  const ctx = {
    config: { workspace: "ws-fixture" },
    log: (line) => calls.logs.push(line),
    readJsonIfExists: () => null,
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

const liveTwoTurnSequence = [tokenTurn("F-057", "pm"), tokenTurn("F-057", "pm-nudge"), tokenTurn("F-057", "pm")];
const liveFiveTurnSequence = [
  tokenTurn("F-057", "pm"),
  tokenTurn("F-057", "pm-nudge"),
  tokenTurn("F-057", "pm"),
  tokenTurn("F-057", "pm-nudge"),
  tokenTurn("F-057", "pm"),
];

describe("F-057 tester: the live loop's actual firing point", () => {
  it("live pattern [pm, nudge, pm] (the real 2nd getVerdict) still continues — nudge is flow turn 4 with the draft path", async () => {
    const { ctx, calls } = nudgeContext({});
    calls.fixture = { tokenLog: liveTwoTurnSequence };
    const verdict = await getVerdict("pm", { id: "F-057" }, "pm", "Working on it.", ctx);
    expect(verdict).toBeNull();
    expect(calls.nudges).toHaveLength(1);
    expect(calls.nudges[0].phase).toBe("pm-nudge");
    expect(calls.nudges[0].prompt).toContain("ws-fixture\\features\\F-057\\verdict-draft.md");
    expect(calls.nudges[0].prompt).toContain("(turn 4)");
    expect(calls.saved?.halted).toBeUndefined();
    expect(calls.notes).toHaveLength(0);
  });

  it("live pattern [pm, nudge, pm, nudge, pm] (the real 3rd getVerdict) parks instead of a 3rd nudge — 5 family turns total", async () => {
    const { ctx, calls } = nudgeContext({});
    calls.fixture = { tokenLog: liveFiveTurnSequence };
    const verdict = await getVerdict("pm", { id: "F-057" }, "pm", "Still working.", ctx);
    expect(verdict).toBeNull();
    expect(calls.nudges).toHaveLength(0); // no 3rd nudge
    expect(calls.saved?.halted?.kind).toBe("verdict-loop");
    expect(calls.logs.some((l) => l.includes("5 consecutive pm turns"))).toBe(true);
  });

  it("the park replaces the nudge for the test-kind live pattern too ([test, test-nudge, test, test-nudge, test])", async () => {
    const { ctx, calls } = nudgeContext({});
    calls.fixture = {
      tokenLog: liveFiveTurnSequence.map((t) => ({
        ...t,
        phase: t.phase === "pm" ? "test" : "test-nudge",
      })),
    };
    await getVerdict("tester", { id: "F-057" }, "test", "Gates green.", ctx);
    expect(calls.nudges).toHaveLength(0);
    expect(calls.saved?.halted?.kind).toBe("verdict-loop");
    expect(calls.saved?.halted?.reason).toContain("consecutive test turns");
  });
});

describe("F-057 tester: park duration follows config.verdictLoopParkMs", () => {
  it("a 5-minute override produces a ~5-minute parkedUntil (not the 1h default)", async () => {
    const { ctx, calls } = nudgeContext({});
    ctx.config = { workspace: "ws-fixture", verdictLoopParkMs: 5 * 60_000 };
    calls.fixture = { tokenLog: liveFiveTurnSequence };
    await getVerdict("pm", { id: "F-057" }, "pm", "Still working.", ctx);
    const parkMs = Date.parse(calls.saved?.halted?.parkedUntil) - Date.now();
    expect(parkMs).toBeGreaterThan(2 * 60_000);
    expect(parkMs).toBeLessThan(10 * 60_000);
  });
});

describe("F-057 tester: deliverable 2 — runFeature keeps the park (static pin, runFeature is module-private)", () => {
  it('every "verdict-missing" halt site is guarded so a verdict-loop park is never clobbered', () => {
    const text = readFileSync(RUN_MJS, "utf8");
    const haltLines = text.split("\n").filter((l) => l.includes('"verdict-missing"'));
    expect(haltLines.length).toBe(2); // exactly the tester + pm verdict-missing branches
    for (const line of haltLines) {
      expect(line).toContain("if (!loadState().halted) await halt(");
    }
  });
});

describe("F-057 tester: real-I/O sandbox — the park through actual state.json + review notes", () => {
  const statePath = join(sandboxState, "state.json");
  const seedState = (tokenLog) =>
    writeFileSync(statePath, JSON.stringify({ halted: null, cyclesDone: 3, tokenLog, verdictMiss: [] }), "utf8");
  const readDiskState = () => JSON.parse(readFileSync(statePath, "utf8"));
  const stubTurn = (calls) => async (...args) => {
    calls.push(args);
    return { ok: true, sessionId: "sandbox-session", text: "" };
  };

  it("4 prior family turns park via REAL state.json + a REAL review note; verdictMiss recorded; no draft file ever created", async () => {
    seedState(liveFiveTurnSequence);
    const nudges = [];
    const verdict = await getVerdict("pm", { id: "F-057" }, "pm", "Still working.", {
      config: { workspace: sandboxWorkspace }, // state I/O stays on the sandbox module config
      turn: stubTurn(nudges),
    });
    expect(verdict).toBeNull();
    expect(nudges).toHaveLength(0);

    const onDisk = readDiskState();
    expect(onDisk.halted?.kind).toBe("verdict-loop");
    expect(onDisk.halted?.reason).toContain("pm ran 5 consecutive pm turns for F-057");
    expect(onDisk.halted?.reason).toContain("F-057, PROP-36");
    expect(onDisk.halted?.at).toBeTruthy();
    expect(Number.isNaN(Date.parse(onDisk.halted?.at))).toBe(false);
    expect(Date.parse(onDisk.halted?.parkedUntil)).toBeGreaterThan(Date.now() + 30 * 60_000);
    expect(Date.parse(onDisk.halted?.parkedUntil)).toBeLessThan(Date.now() + 2 * 60 * 60_000);
    expect(onDisk.verdictMiss).toHaveLength(1); // F-044 instrumentation ran through real I/O too

    const notesDir = join(sandboxWorkspace, "review-notes");
    const noteFiles = existsSync(notesDir) ? readdirSync(notesDir) : [];
    const noteFile = noteFiles.find((f) => f.endsWith("-verdict-loop.md"));
    expect(noteFile).toBeTruthy();
    const note = readFileSync(join(notesDir, noteFile), "utf8");
    expect(note).toContain("F-057");
    expect(note).toContain("consecutive pm turns");
    expect(note).toContain("verdict-draft.md");
    expect(note).toContain("--resume");

    // AC 3 at the filesystem level: the orchestrator neither creates nor
    // leaves a draft; only the verdict file is ever its input.
    expect(existsSync(join(sandboxWorkspace, "features", "F-057", "verdict-draft.md"))).toBe(false);
    expect(existsSync(join(sandboxWorkspace, "features", "F-057", "pm-verdict.json"))).toBe(false);
  });

  it("3 prior family turns continue through real I/O — nudge runs, state.json carries no halted, no park artifacts", async () => {
    seedState(liveTwoTurnSequence);
    // No NEW park artifacts: the review-notes dir may already exist (the park
    // test above shares this sandbox), so compare the file set — a continue
    // must not add a note.
    const notesDir = join(sandboxWorkspace, "review-notes");
    const notesBefore = existsSync(notesDir) ? readdirSync(notesDir).sort() : [];
    const nudges = [];
    const verdict = await getVerdict("pm", { id: "F-057" }, "pm", "Working on it.", {
      config: { workspace: sandboxWorkspace },
      turn: stubTurn(nudges),
    });
    expect(verdict).toBeNull();
    expect(nudges).toHaveLength(1);
    expect(nudges[0][4]).toBe("pm-nudge");
    // The live 2nd nudge (flow turn 4) carries the sandbox workspace's draft path
    expect(nudges[0][2]).toContain(`${sandboxWorkspace}\\features\\F-057\\verdict-draft.md`);

    const onDisk = readDiskState();
    expect(onDisk.halted ?? null).toBeNull();
    const notesAfter = existsSync(notesDir) ? readdirSync(notesDir).sort() : [];
    expect(notesAfter).toEqual(notesBefore);
  });
});
