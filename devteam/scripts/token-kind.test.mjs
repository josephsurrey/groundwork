// F-070 (PROP-55 + PROP-50 + PROP-53 accounting half): turnKind/durationMs
// stamping on the tokenLog entries.
//
// Two layers, matching the F-069 split:
//   * recordTurnTokens (run.mjs) with injected context — the pure seam: the
//     stamp rides the entry into state.json AND the append-only sidecar when
//     the caller knows it, and stays ABSENT when it does not (legacy
//     tolerance, never a guessed value);
//   * turn() itself (mocked ./lib/opencode.mjs — no LLM, no real API) — the
//     classification on each path where the retry/nudge/breaker shapes are
//     already distinguished: normal, retry (the attempt ladder), nudge (the
//     `-nudge` phase, PROP-50's flag), breaker-continuation (the F-032
//     fresh-session continuation). Drives through the REAL recordTurnTokens
//     so the recorded entries are the production shape.
//
// Sandbox: GV_DEVTEAM_CONFIG points at a temp config.json whose state/
// workspace dirs live under a temp root, set BEFORE run.mjs is dynamically
// imported (the token-continuity-turn-drive.test.mjs pattern). Nothing
// outside the temp root is touched.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// NOTE: run.mjs is imported DYNAMICALLY in beforeAll only — a static import
// would load it before the sandbox env below is set, and the cached module
// would then drive the REAL state/sidecar paths (the F-069 pollution class).

// ---------------------------------------------------------------- pure seam

describe("recordTurnTokens turnKind/durationMs stamping (F-070)", () => {
  function harness(state, usage = { input: 1_000, output: 100, reasoning: 0 }) {
    const saved = [];
    const sidecar = [];
    return {
      saved,
      sidecar,
      context: {
        sessionTokens: () => usage,
        loadState: () => state,
        saveState: (s) => saved.push(s),
        appendTokenLog: (line) => sidecar.push(line),
        writeReviewNote: () => {},
        log: () => {},
      },
    };
  }

  it("stamps turnKind and a finite durationMs onto the entry and the sidecar record", () => {
    const state = { tokenLog: [] };
    const { saved, sidecar, context } = harness(state);
    run.recordTurnTokens("gv-builder", "F-070", "build", "ses_k", { ...context, turnKind: "retry", durationMs: 1234 });
    const entry = saved[0].tokenLog.at(-1);
    expect(entry.turnKind).toBe("retry");
    expect(entry.durationMs).toBe(1234);
    // The sidecar line is the same self-contained record (F-069's shape).
    expect(sidecar).toHaveLength(1);
    expect(sidecar[0]).toEqual(entry);
  });

  it("absent caller knowledge stays absent — no turnKind, no durationMs (legacy tolerance)", () => {
    const state = { tokenLog: [] };
    const { saved, context } = harness(state);
    run.recordTurnTokens("gv-pm", "F-070", "pm", "ses_l", context);
    const entry = saved[0].tokenLog.at(-1);
    expect(entry.turnKind).toBeUndefined();
    expect(entry.durationMs).toBeUndefined();
  });

  it("durationMs stamps a 0 (finite) but never NaN or a string", () => {
    const state = { tokenLog: [] };
    const a = harness(state);
    run.recordTurnTokens("gv-builder", "F-070", "build", "ses_0", { ...a.context, turnKind: "normal", durationMs: 0 });
    expect(a.saved[0].tokenLog.at(-1).durationMs).toBe(0);

    const b = harness(state);
    run.recordTurnTokens("gv-builder", "F-070", "build", "ses_nan", { ...b.context, turnKind: "normal", durationMs: Number.NaN });
    expect(b.saved[0].tokenLog.at(-1).durationMs).toBeUndefined();

    const c = harness(state);
    run.recordTurnTokens("gv-builder", "F-070", "build", "ses_str", { ...c.context, turnKind: "normal", durationMs: "5000" });
    expect(c.saved[0].tokenLog.at(-1).durationMs).toBeUndefined();
  });

  it("an empty-string turnKind stays absent (stamp only a real classification)", () => {
    const state = { tokenLog: [] };
    const { saved, context } = harness(state);
    run.recordTurnTokens("gv-builder", "F-070", "build", "ses_e", { ...context, turnKind: "", durationMs: 5 });
    expect(saved[0].tokenLog.at(-1).turnKind).toBeUndefined();
  });
});

// ---------------------------------------------------------------- turn() drives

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
  backoffMs: vi.fn(() => 0), // instant retry ladder: no real waits
  killAllChildren: vi.fn(() => {}),
  sessionTokens: vi.fn((sid) => h.sessionTokens(sid)),
}));

const scriptsDir = dirname(fileURLToPath(import.meta.url)); // <devteam>/scripts
const devteamDir = dirname(scriptsDir); // <repo>/devteam
const tmpRoot = mkdtempSync(join(tmpdir(), "gv-f070-kind-"));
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

function recorded(featureId) {
  const s = JSON.parse(readFileSync(join(sandboxState, "state.json"), "utf8"));
  return (s.tokenLog ?? []).filter((e) => e.feature === featureId);
}
function sideFor(featureId) {
  const p = join(sandboxState, "tokenLog.jsonl");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l))
    .filter((l) => l.feature === featureId);
}

describe("turn() drives — turnKind per path (F-070, AC 1)", () => {
  it("a first-attempt success on a base phase records turnKind 'normal' with the attempt's durationMs", async () => {
    h.calls = [];
    h.results = [{ ok: true, sessionId: "ses_k_norm", text: "done", durationMs: 42_000 }];
    h.sessionTokens = () => ({ input: 1_000, output: 100, reasoning: 0 });
    await run.turn("builder", { id: "F-070-K1", title: "drive" }, "build it", null, "build");
    expect(recorded("F-070-K1").at(-1)).toMatchObject({ turnKind: "normal", durationMs: 42_000 });
  });

  it("a turn that went through the retry ladder (rate_limit, same-session resume) records 'retry'", async () => {
    h.calls = [];
    h.results = [
      { ok: false, sessionId: "ses_k_retry", text: "", stderr: "429 too many requests", errorClass: "rate_limit", durationMs: 1_000 },
      { ok: true, sessionId: "ses_k_retry", text: "done", durationMs: 7_000 },
    ];
    h.sessionTokens = () => ({ input: 2_000, output: 200, reasoning: 0 });
    await run.turn("builder", { id: "F-070-K2", title: "drive" }, "build it", "ses_k_retry", "build");
    // One recorded entry per turn() call — the retry ladder's burn is inside
    // it (session-cumulative), the stamp names the shape.
    const entries = recorded("F-070-K2");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ turnKind: "retry", durationMs: 7_000 });
  });

  it("a nudge phase (the F-044 verdict nudge) records 'nudge'", async () => {
    h.calls = [];
    h.results = [{ ok: true, sessionId: "ses_k_nudge", text: "done", durationMs: 3_000 }];
    h.sessionTokens = () => ({ input: 1_500, output: 150, reasoning: 0 });
    await run.turn("pm", { id: "F-070-K3", title: "drive" }, "nudge prompt", "ses_prev_pm", "pm-nudge");
    expect(recorded("F-070-K3").at(-1)).toMatchObject({ turnKind: "nudge", phase: "pm-nudge" });
  });

  it("a nudge that also went through the retry ladder still records 'nudge' (the PROP-50 flag wins over 'retry')", async () => {
    h.calls = [];
    h.results = [
      { ok: false, sessionId: "ses_k_nudge2", text: "", stderr: "429", errorClass: "rate_limit", durationMs: 1_000 },
      { ok: true, sessionId: "ses_k_nudge2", text: "done", durationMs: 2_000 },
    ];
    h.sessionTokens = () => ({ input: 1_500, output: 150, reasoning: 0 });
    await run.turn("tester", { id: "F-070-K4", title: "drive" }, "nudge prompt", "ses_k_nudge2", "test-nudge");
    expect(recorded("F-070-K4").at(-1)).toMatchObject({ turnKind: "nudge" });
  });

  it("a breaker continuation records 'breaker-continuation'; the retired deep turn recorded 'normal'", async () => {
    h.calls = [];
    h.results = [
      { ok: true, sessionId: "ses_k_deep", text: "deep", durationMs: 11_000 },
      { ok: true, sessionId: "ses_k_after", text: "recovered", durationMs: 12_000 },
    ];
    // ses_k_deep is over the builder's 3M session breaker (real config.json
    // thresholds); the continuation's fresh session is not.
    h.sessionTokens = (sid) =>
      sid === "ses_k_deep"
        ? { input: 3_500_000, output: 10_000, reasoning: 0 }
        : { input: 500_000, output: 1_000, reasoning: 0 };
    await run.turn("builder", { id: "F-070-K5", title: "drive" }, "build it", null, "build");
    const entries = recorded("F-070-K5");
    expect(entries).toHaveLength(2);
    // The deep turn completed before the trip check — it was, at record time,
    // a normal turn (the breaker evidence lives in the review note).
    expect(entries[0]).toMatchObject({ turnKind: "normal", durationMs: 11_000 });
    expect(entries[1]).toMatchObject({ turnKind: "breaker-continuation", durationMs: 12_000 });
    // The same stamps landed in the append-only sidecar.
    expect(sideFor("F-070-K5").map((l) => l.turnKind)).toEqual(["normal", "breaker-continuation"]);
  });

  it("a success result without durationMs records with the field absent (tolerance), turnKind intact", async () => {
    h.calls = [];
    h.results = [{ ok: true, sessionId: "ses_k_nodur", text: "done" }];
    h.sessionTokens = () => ({ input: 1_000, output: 100, reasoning: 0 });
    await run.turn("builder", { id: "F-070-K6", title: "drive" }, "build it", null, "build");
    const entry = recorded("F-070-K6").at(-1);
    expect(entry.turnKind).toBe("normal");
    expect(entry.durationMs).toBeUndefined();
  });

  it("tester probe (F-070 precedence flag): a breaker'd nudge records 'breaker-continuation', the retired deep turn 'nudge'", async () => {
    // The builder's precedence interpretation (breaker-continuation > nudge)
    // was pinned by no test: K5's breaker drive runs a base phase, K3/K4's
    // nudge drives never trip the breaker — so swapping the first two terms of
    // the ternary chain would pass every existing test while re-stamping a
    // breaker'd nudge as plain "nudge" (the premium line would still catch it
    // via the phase suffix, but the replay-tax kind split would lie). This
    // drive pins the flagged interpretation on the only path that shows it.
    h.calls = [];
    h.results = [
      { ok: true, sessionId: "ses_k_bn", text: "deep nudge", durationMs: 9_000 },
      { ok: true, sessionId: "ses_k_bn2", text: "recovered", durationMs: 4_000 },
    ];
    // ses_k_bn is over the pm's 1M session breaker (real config thresholds);
    // the continuation's fresh session is not.
    h.sessionTokens = (sid) =>
      sid === "ses_k_bn" ? { input: 1_500_000, output: 5_000, reasoning: 0 } : { input: 300_000, output: 1_000, reasoning: 0 };
    await run.turn("pm", { id: "F-070-K7", title: "drive" }, "nudge prompt", null, "pm-nudge");
    const entries = recorded("F-070-K7");
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ turnKind: "nudge", phase: "pm-nudge", durationMs: 9_000 });
    expect(entries[1]).toMatchObject({ turnKind: "breaker-continuation", phase: "pm-nudge", durationMs: 4_000 });
  });
});
