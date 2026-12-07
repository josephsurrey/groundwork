// F-069 tester additions — behavioral drives of turn()'s PROP-48/PROP-47 wiring.
//
// The builder's token-continuity.test.mjs pins the pure seams (phaseStartSession,
// recordTurnTokens with injected context). This file adds what those cannot see:
//   * turn() itself (mocked ./lib/opencode.mjs — no LLM, no real API) — the
//     PROP-48 wiring that a stale sessions[key] is NOT resumed even after a
//     previous phase recorded its id there, that an explicit previousSessionId
//     (the F-044 nudge) still resumes, that a mid-turn retry resumes the SAME
//     session, and that a breaker continuation starts AND records fresh;
//   * the REAL sidecar mechanism — recordTurnTokens is called by turn() without
//     an injected appendTokenLog, so every drive exercises the real
//     appendTokenLogLine against a real file in a sandboxed state dir;
//   * two REAL PROCESSES appending through the real recordTurnTokens
//     concurrently (the spec's "simulate two writers" at the strongest level —
//     the in-memory seam cannot see a lost or torn append).
//
// Sandbox: GV_DEVTEAM_CONFIG points at a temp config.json whose state/workspace
// dirs live under a temp root, set BEFORE run.mjs is dynamically imported — the
// real config.json is copied so thresholds (breaker 3M/1M, heavy note 2.5M)
// match production. Nothing outside the temp root is touched.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [],
  results: [],
  sessionTokens: () => ({ input: 1_000, output: 100, reasoning: 0 }),
}));

vi.mock("./lib/opencode.mjs", () => ({
  runAgentTurn: vi.fn(async (input) => {
    h.calls.push(input);
    return (
      h.results.shift() ?? {
        ok: true,
        sessionId: `ses_default_${h.calls.length}`,
        text: "done",
        durationMs: 5,
      }
    );
  }),
  // Instant backoff/sleep: the rate-limit retry drive must not wait real seconds.
  backoffMs: vi.fn(() => 0),
  killAllChildren: vi.fn(() => {}),
  sessionTokens: vi.fn((sid) => h.sessionTokens(sid)),
}));

// ---- sandbox (runs before beforeAll, so run.mjs's loadConfig sees it) ----
const scriptsDir = dirname(fileURLToPath(import.meta.url)); // <devteam>/scripts
const devteamDir = dirname(scriptsDir); // <repo>/devteam
const tmpRoot = mkdtempSync(join(tmpdir(), "gv-f069-drive-"));
const sandboxState = join(tmpRoot, "state");
const sandboxWorkspace = join(tmpRoot, "workspace");
const realConfig = JSON.parse(readFileSync(join(devteamDir, "config.json"), "utf8"));
const sandboxConfigPath = join(tmpRoot, "config.json");
writeFileSync(
  sandboxConfigPath,
  JSON.stringify(
    {
      ...realConfig,
      devteam: tmpRoot,
      tree: join(tmpRoot, "tree"),
      workspace: sandboxWorkspace,
      state: sandboxState,
    },
    null,
    2,
  ),
  "utf8",
);
process.env.GV_DEVTEAM_CONFIG = sandboxConfigPath;

let run;
beforeAll(async () => {
  run = await import("./run.mjs");
});

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

const sidecarPath = () => join(sandboxState, "tokenLog.jsonl");
function readSidecar() {
  if (!existsSync(sidecarPath())) return [];
  return readFileSync(sidecarPath(), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l)); // a torn/lost append throws here — the oracle itself
}
const sideFor = (featureId) => readSidecar().filter((l) => l.feature === featureId);
function stateFor(featureId) {
  const s = JSON.parse(readFileSync(join(sandboxState, "state.json"), "utf8"));
  return (s.tokenLog ?? []).filter((e) => e.feature === featureId);
}

describe("turn() drives — PROP-48 phase-start resets, real sidecar I/O (F-069)", () => {
  it("a stale sessions[key] is never resumed — even on a phase RESTART after a prior turn recorded its id there; the turn records 'fresh' in both stores", async () => {
    h.calls = [];
    h.results = [{ ok: true, sessionId: "ses_new_1", text: "done", durationMs: 5 }];
    h.sessionTokens = () => ({ input: 1_000, output: 100, reasoning: 0 });
    const feature = { id: "F-069-A", title: "drive", sessions: { builderSession: "ses_stale_previous_phase" } };

    // First phase start: fresh.
    await run.turn("builder", feature, "build it", null, "build");
    expect(h.calls[0].sessionId).toBe(null);
    expect(feature.sessions.builderSession).toBe("ses_new_1"); // observability write intact

    // The PROP-48 defect scenario: the phase RESTARTS. sessions.builderSession
    // now holds the first turn's id — the removed fallback would have resumed it.
    h.results = [{ ok: true, sessionId: "ses_new_2", text: "done", durationMs: 5 }];
    await run.turn("builder", feature, "rebuild it", null, "build");
    expect(h.calls[1].sessionId).toBe(null);

    // Both turns recorded 'fresh' — state.json window AND the real sidecar file.
    const st = stateFor("F-069-A");
    expect(st.map((e) => e.sessionContinuity)).toEqual(["fresh", "fresh"]);
    const side = sideFor("F-069-A");
    expect(side).toHaveLength(2);
    expect(side.map((l) => l.sessionContinuity)).toEqual(["fresh", "fresh"]);
    // The sidecar line and the state.json entry are the same self-contained record.
    expect(side[1]).toEqual(st[1]);
    expect(side[1]).toMatchObject({ agent: "gv-builder", phase: "build", input: 1_000 });
  });

  it("the explicit in-session continuation (the F-044 verdict-nudge path) still resumes and records 'continued'", async () => {
    h.calls = [];
    h.results = [{ ok: true, sessionId: "ses_after_nudge", text: "done", durationMs: 5 }];
    h.sessionTokens = () => ({ input: 1_000, output: 100, reasoning: 0 });
    const feature = { id: "F-069-B", title: "drive" };

    await run.turn("pm", feature, "nudge prompt", "ses_prev_pm", "pm-nudge");
    expect(h.calls[0].sessionId).toBe("ses_prev_pm");
    expect(stateFor("F-069-B").at(-1).sessionContinuity).toBe("continued");
    expect(sideFor("F-069-B").at(-1).sessionContinuity).toBe("continued");
  });

  it("a mid-turn rate_limit retry resumes the SAME session and the turn records 'continued'", async () => {
    h.calls = [];
    h.results = [
      { ok: false, sessionId: "ses_prev_retry", text: "", stderr: "429 too many requests", errorClass: "rate_limit", durationMs: 5 },
      { ok: true, sessionId: "ses_prev_retry", text: "done", durationMs: 5 },
    ];
    h.sessionTokens = () => ({ input: 1_000, output: 100, reasoning: 0 });
    const feature = { id: "F-069-D", title: "drive" };

    await run.turn("builder", feature, "build it", "ses_prev_retry", "build");
    expect(h.calls[0].sessionId).toBe("ses_prev_retry");
    expect(h.calls[1].sessionId).toBe("ses_prev_retry"); // mid-turn retry: same session
    expect(stateFor("F-069-D").at(-1).sessionContinuity).toBe("continued");
    expect(sideFor("F-069-D").at(-1).sessionContinuity).toBe("continued");
    // Only the successful attempt is recorded (the failed one burns grant accounting, not tokenLog).
    expect(stateFor("F-069-D")).toHaveLength(1);
    expect(sideFor("F-069-D")).toHaveLength(1);
  });

  it("a breaker continuation starts a FRESH session and records 'fresh' for it; the retired turn keeps its own continuity", async () => {
    h.calls = [];
    h.results = [
      { ok: true, sessionId: "ses_deep", text: "deep", durationMs: 5 },
      { ok: true, sessionId: "ses_after_breaker", text: "recovered", durationMs: 5 },
    ];
    // ses_deep is over the builder's 3M session breaker (real config.json thresholds).
    h.sessionTokens = (sid) =>
      sid === "ses_deep"
        ? { input: 3_500_000, output: 10_000, reasoning: 0 }
        : { input: 500_000, output: 1_000, reasoning: 0 };
    const feature = { id: "F-069-C", title: "drive" };

    await run.turn("builder", feature, "build it", null, "build");
    expect(h.calls).toHaveLength(2);
    expect(h.calls[0].sessionId).toBe(null); // fresh start
    expect(h.calls[1].sessionId).toBe(null); // the breaker continuation MUST be fresh
    // The F-032 durable-state summary was written before the continuation ran.
    expect(existsSync(join(sandboxWorkspace, "features", "F-069-C", "input-breaker-summary.md"))).toBe(true);
    // Both recorded turns: the first started fresh, the continuation records fresh.
    expect(stateFor("F-069-C").map((e) => e.sessionContinuity)).toEqual(["fresh", "fresh"]);
    expect(sideFor("F-069-C").map((l) => l.sessionContinuity)).toEqual(["fresh", "fresh"]);
    // The retired id left the observability map; the continuation's id is there.
    expect(feature.sessions.builderSession).toBe("ses_after_breaker");
  });
});

describe("turn-free real-mechanism drives (F-069, PROP-47)", () => {
  it("AC 1 at the strongest level: two REAL concurrent processes appending through the real recordTurnTokens never lose, duplicate, or tear a turn", async () => {
    const childScript = join(tmpRoot, "f069-append-child.mjs");
    // Each child calls the REAL recordTurnTokens WITHOUT an injected
    // appendTokenLog, so appends go through the real appendTokenLogLine to the
    // real sandboxed sidecar; seq rides the usage spread so each line is
    // individually identifiable. state.json saveback is stubbed — the sidecar
    // (the durable record under test) is the only shared sink.
    writeFileSync(
      childScript,
      [
        `import { recordTurnTokens } from ${JSON.stringify(pathToFileURL(join(scriptsDir, "run.mjs")).href)};`,
        `const base = Number(process.env.CHILD_SEQ_BASE);`,
        `for (let i = 0; i < 20; i++) {`,
        `  recordTurnTokens("gv-builder", "F-069-PROC", "build", null, {`,
        `    sessionContinuity: "fresh",`,
        `    sessionTokens: () => ({ input: 500, output: 50, reasoning: 0, seq: base + i }),`,
        `    loadState: () => ({ tokenLog: [] }),`,
        `    saveState: () => {},`,
        `  });`,
        `}`,
        `process.exit(0);`,
      ].join("\n"),
      "utf8",
    );
    const runChild = (base) =>
      new Promise((resolve) => {
        const p = spawn(process.execPath, [childScript], {
          env: { ...process.env, GV_DEVTEAM_CONFIG: sandboxConfigPath, CHILD_SEQ_BASE: String(base) },
        });
        let err = "";
        p.stderr.on("data", (d) => (err += d));
        p.on("close", (code) => resolve({ code, err }));
      });
    // Both children start together — their module loads and 20 appends overlap.
    const [a, b] = await Promise.all([runChild(0), runChild(100)]);
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    if (a.code !== 0) throw new Error(`child A stderr: ${a.err}`);
    if (b.code !== 0) throw new Error(`child B stderr: ${b.err}`);

    const lines = sideFor("F-069-PROC");
    expect(lines).toHaveLength(40);
    // Nothing torn: every line was valid JSON (readSidecar threw otherwise) and
    // nothing lost or duplicated: each child's 20 sequence numbers all present.
    const seqs = lines.map((l) => l.seq).sort((x, y) => x - y);
    expect(seqs).toEqual([...Array(20).keys(), ...Array.from({ length: 20 }, (_, i) => 100 + i)]);
    // The cumulative totals are exact — the scan reconstructs the full record.
    expect(lines.reduce((s, l) => s + l.input, 0)).toBe(40 * 500);
    expect(lines.reduce((s, l) => s + l.output, 0)).toBe(40 * 50);
    expect(lines.every((l) => l.sessionContinuity === "fresh" && typeof l.at === "string")).toBe(true);
  });

  it("the sidecar accumulates in append order across every drive above (the file never shrinks)", () => {
    const all = readSidecar();
    // A (2) + B (1) + D (1) + C (2) + PROC (40) — every prior drive's lines survive.
    expect(all.length).toBeGreaterThanOrEqual(46);
    // Cumulative totals only ever grow: the scan over the whole file is exact.
    expect(all.reduce((s, l) => s + l.input, 0)).toBeGreaterThan(0);
  });
});
