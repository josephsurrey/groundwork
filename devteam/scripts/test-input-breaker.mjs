/**
 * Break-check for the within-session input breaker (F-032, PROP-13; folds
 * PROP-7's pm breaker). Mirrors test-verdict-extract.mjs: a sandboxed
 * workspace/state/tree via GV_DEVTEAM_CONFIG set BEFORE run.mjs is imported,
 * so every side effect (state summary, review note, log lines) lands in the
 * sandbox — nothing touches the real pipeline state.
 *
 * Layers of controlled evidence:
 *  1. STUBBED decision checks (no LLM): threshold boundaries (trip only when
 *     cumulative input strictly EXCEEDS the limit), the s.tokSeen fallback
 *     when the token API is unavailable, unkeyed roles never tripping, the
 *     summary written BEFORE the continuation prompt is returned, the stored
 *     session retired, and the prompt being continuationPrompt + summary
 *     pointer.
 *  2. REAL controlled run: the real turn() loop (exported) over real opencode
 *     turns with a deliberately low builder threshold (1 token) — the first
 *     completed model call trips the breaker, the log shows the trip, and the
 *     turn continues in a FRESH session (log line "session: new").
 *  3. Production thresholds: (a) decision-layer — the real completed turn's
 *     cumulative input measured against the production limits does not trip;
 *     (b) end-to-end — the script re-spawns itself with --real-only and a
 *     production-threshold sandbox config: one tiny real turn, no trip, no
 *     summary, session kept (behavior unchanged).
 *
 * Run: node devteam\scripts\test-input-breaker.mjs
 * (the real runs cost three tiny LLM turns on the configured free-tier model)
 * --stub-only runs layer 1 only (no LLM turns, nothing spawns) — quick
 * re-verification that is safe while a real pipeline turn is live.
 * Exit 0 = all checks pass; exit 1 = at least one check failed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ensureDirs, readJsonIfExists, writeJsonAtomic, DEVTEAM } from "./lib/config.mjs";
import { continuationPrompt } from "./lib/prompts.mjs";

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) {
    console.log(`PASS: ${name}`);
  } else {
    failures++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

const PRODUCTION_BREAKER = { builder: 3000000, tester: 3000000, pm: 1000000 };
const TINY_PROMPT = "Reply with exactly OK and nothing else. Do not use any tools.";
// The continuation turn re-establishes state from the spec (the summary points
// there), so the sandbox feature needs a TRIVIAL completable spec — otherwise
// the real continuation turn flounders in an empty tree until its timeout.
const specFor = (id) =>
  [
    `# ${id}: input-breaker controlled run`,
    ``,
    `## Task`,
    ``,
    `Reply with exactly OK and nothing else. Do not use any tools.`,
    `Nothing else is required; there is no code to write and no branch to create.`,
    ``,
    `## Out of scope`,
    ``,
    `Everything else.`,
  ].join("\n") + "\n";

/** A sandbox config.json (real base, sandboxed paths, breaker overridden). */
function sandboxConfig(sandbox, breaker, timeouts) {
  const base = readJsonIfExists(join(DEVTEAM, "config.json")) ?? {};
  const cfgPath = join(sandbox, "config.json");
  mkdirSync(join(sandbox, "tree"), { recursive: true }); // runAgentTurn's cwd
  mkdirSync(join(sandbox, "workspace", "features"), { recursive: true });
  writeJsonAtomic(cfgPath, {
    ...base,
    state: join(sandbox, "state"),
    workspace: join(sandbox, "workspace"),
    tree: join(sandbox, "tree"),
    turnTimeoutMs: timeouts.turnTimeoutMs,
    inactivityTimeoutMs: timeouts.inactivityTimeoutMs,
    sessionInputBreaker: breaker,
  });
  return cfgPath;
}

// ---------------------------------------------------------------- child mode

if (process.argv.includes("--real-only")) {
  // Parent already set GV_DEVTEAM_CONFIG (production-threshold sandbox).
  const cfgObj = readJsonIfExists(process.env.GV_DEVTEAM_CONFIG);
  const featureDir = join(cfgObj.workspace, "features", "F-906");
  mkdirSync(featureDir, { recursive: true });
  writeFileSync(join(featureDir, "spec.md"), specFor("F-906"), "utf8");
  const { turn } = await import("./run.mjs");
  const feature = { id: "F-906", title: "breaker production-threshold run", kind: "build", milestone: "infra", sessions: {} };
  const result = await turn("builder", feature, TINY_PROMPT, null, "build");
  const logText = readFileSync(join(cfgObj.state, "logs", "orchestrator.log"), "utf8");
  check("production run: turn completed ok", result.ok === true, JSON.stringify({ ok: result.ok, errorClass: result.errorClass }));
  check("production run: exactly one turn started", (logText.match(/→ gv-builder turn/g) ?? []).length === 1, `${(logText.match(/→ gv-builder turn/g) ?? []).length} turn lines`);
  check("production run: no breaker trip line", !logText.includes("input breaker ("), "unexpected trip line");
  check("production run: no state summary written", !existsSync(join(cfgObj.workspace, "features", "F-906", "input-breaker-summary.md")));
  check("production run: session kept (not retired)", !!result.sessionId && feature.sessions.builderSession === result.sessionId);
  if (failures > 0) process.exit(1);
  console.log("real-only production run clean.");
  process.exit(0);
}

// ---------------------------------------------------------------- main mode

const sandbox = mkdtempSync(join(tmpdir(), "gv-f032-check-"));
const cfgPath = sandboxConfig(sandbox, { builder: 1, tester: 1, pm: 1 }, { turnTimeoutMs: 180_000, inactivityTimeoutMs: 90_000 });
// Must be set BEFORE run.mjs is imported: its module-level loadConfig() reads it.
process.env.GV_DEVTEAM_CONFIG = cfgPath;
const { breakerReading, inputBreakerContinuation, turn } = await import("./run.mjs");
ensureDirs(readJsonIfExists(cfgPath));
const sandboxLog = () => {
  try {
    return readFileSync(join(sandbox, "state", "logs", "orchestrator.log"), "utf8");
  } catch {
    return "";
  }
};

try {
  // ---- 1. stubbed decision checks (production limits, fake token readings)
  const ctx = (tokens, extra = {}) => ({
    config: { sessionInputBreaker: PRODUCTION_BREAKER },
    sessionTokens: typeof tokens === "function" ? tokens : () => tokens,
    log: () => {},
    writeReviewNote: () => {},
    saveQueue: () => {},
    ...extra,
  });
  const sid = "sess-fake-1";
  const over = { input: 3_100_000, output: 50_000, reasoning: 10_000 };
  const under = { input: 2_990_000, output: 50_000, reasoning: 10_000 };

  check("reading: over-threshold builder reading detected", breakerReading("builder", sid, ctx(over))?.input === 3_100_000);
  check("boundary: exactly-at-threshold does NOT trip (strictly greater)", inputBreakerContinuation("builder", "build", { id: "F-900" }, {}, "builderSession", sid, ctx({ input: 3_000_000, output: 1, reasoning: 0 })) === null);
  check("boundary: just-under-threshold does NOT trip", inputBreakerContinuation("builder", "build", { id: "F-900" }, {}, "builderSession", sid, ctx(under)) === null);
  check("unkeyed role: planner never trips (10M input)", breakerReading("planner", sid, ctx({ input: 10_000_000, output: 1, reasoning: 0 })) === null);
  check("pm: 1.2M trips the 1M pm threshold", (() => {
    const sessions = { pmSession: sid };
    const prompt = inputBreakerContinuation("pm", "pm", { id: "F-900" }, sessions, "pmSession", sid, ctx({ input: 1_200_000, output: 1, reasoning: 0 }));
    return !!prompt && !sessions.pmSession;
  })());
  check("pm: 0.9M does not trip", inputBreakerContinuation("pm", "pm", { id: "F-900" }, { pmSession: sid }, "pmSession", sid, ctx({ input: 900_000, output: 1, reasoning: 0 })) === null);
  check("no session id: breaker cannot apply", breakerReading("builder", null, ctx(over)) === null);

  // tokSeen fallback: token API unavailable → the state's last-seen cumulative.
  const fallbackCtx = ctx(null, { loadState: () => ({ tokSeen: { [sid]: { input: 3_200_000, output: 1, reasoning: 0 } } }) });
  const fallback = breakerReading("builder", sid, fallbackCtx);
  check("tokSeen fallback: used when the token API is unavailable", fallback?.input === 3_200_000, JSON.stringify(fallback));
  check(
    "tokSeen fallback: trips through the continuation path too",
    (() => {
      const sessions = { builderSession: sid };
      const prompt = inputBreakerContinuation("builder", "build", { id: "F-900" }, sessions, "builderSession", sid, fallbackCtx);
      return !!prompt && !sessions.builderSession;
    })(),
  );

  // Trip actions: summary BEFORE continuation, session retired, prompt seeded.
  const notes = [];
  const tripCtx = ctx(over, { writeReviewNote: (kind, title, body) => notes.push({ kind, title, body }) });
  const sessions = { builderSession: sid };
  const tripPrompt = inputBreakerContinuation("builder", "build", { id: "F-900" }, sessions, "builderSession", sid, tripCtx);
  const summaryPath = join(sandbox, "workspace", "features", "F-900", "input-breaker-summary.md");
  const summary = existsSync(summaryPath) ? readFileSync(summaryPath, "utf8") : "";
  check("trip: continuation prompt returned", typeof tripPrompt === "string" && tripPrompt.length > 0);
  check("trip: prompt is the existing continuationPrompt", tripPrompt.startsWith(continuationPrompt({ workspace: "x" }, "reason").split(" (")[0]), tripPrompt?.slice(0, 80));
  check("trip: session retired from the feature's sessions map", !sessions.builderSession, JSON.stringify(sessions));
  check("trip: state summary written to the feature handoff dir", summary.includes("sess-fake-1") && summary.includes("3100000") && summary.includes("do not redo completed work"), summary.slice(0, 120));
  check("trip: prompt seeds the continuation with the summary path", tripPrompt.includes(summaryPath), tripPrompt?.slice(-160));
  check("trip: incident note written (kind input-breaker)", notes.length === 1 && notes[0].kind === "input-breaker", JSON.stringify(notes));
  check("trip: no continuation prompt when under threshold (no summary either)", (() => {
    const s2 = { builderSession: sid };
    const p = inputBreakerContinuation("builder", "build", { id: "F-901" }, s2, "builderSession", sid, ctx(under));
    return p === null && s2.builderSession === sid && !existsSync(join(sandbox, "workspace", "features", "F-901", "input-breaker-summary.md"));
  })());

  // ---- tester additions (F-032 verification pass): adversarial boundaries,
  // degenerate token payloads, the summary-write-failure fallback, and a
  // real-config drift guard. All stubbed (no LLM turns).
  check("reading: tester over-threshold detected (3.1M vs tester 3.0M)", breakerReading("tester", sid, ctx(over))?.input === 3_100_000);
  check("boundary pm: exactly-at pm threshold (1.0M) does NOT trip", inputBreakerContinuation("pm", "pm", { id: "F-900" }, { pmSession: sid }, "pmSession", sid, ctx({ input: 1_000_000, output: 1, reasoning: 0 })) === null);
  check("boundary tester: exactly-at tester threshold (3.0M) does NOT trip", inputBreakerContinuation("tester", "test", { id: "F-900" }, { testerSession: sid }, "testerSession", sid, ctx({ input: 3_000_000, output: 1, reasoning: 0 })) === null);
  check("degenerate reading: token payload without input coalesces to 0 and never trips", inputBreakerContinuation("builder", "build", { id: "F-900" }, { builderSession: sid }, "builderSession", sid, ctx({})) === null);
  check("tokSeen fallback: zero-input entry yields no reading (never trips)", breakerReading("builder", sid, ctx(null, { loadState: () => ({ tokSeen: { [sid]: { input: 0 } } }) })) === null);

  // Summary-write-failure fallback: when the summary file cannot be written
  // (here: a DIRECTORY occupies the summary path), the catch path must still
  // retire the session and return a usable continuation prompt WITHOUT a
  // summary pointer, and the incident note must flag the failed write.
  const f902Dir = join(sandbox, "workspace", "features", "F-902");
  mkdirSync(join(f902Dir, "input-breaker-summary.md"), { recursive: true }); // directory where the summary FILE goes
  const failureNotes = [];
  const failureCtx = ctx(over, { writeReviewNote: (kind, title, body) => failureNotes.push({ kind, title, body }) });
  const failureSessions = { builderSession: sid };
  const failurePrompt = inputBreakerContinuation("builder", "build", { id: "F-902" }, failureSessions, "builderSession", sid, failureCtx);
  check(
    "failure: summary write failure still retires the session and returns a continuation prompt",
    typeof failurePrompt === "string" && failurePrompt.length > 0 && !failureSessions.builderSession,
    JSON.stringify({ prompt: failurePrompt?.slice(0, 80), sessions: failureSessions }),
  );
  check("failure: prompt carries NO summary pointer when the summary write failed", !!failurePrompt && !failurePrompt.includes("input-breaker-summary.md"), failurePrompt?.slice(-160));
  check("failure: incident note flags the failed summary write", failureNotes.length === 1 && failureNotes[0].kind === "input-breaker" && `${failureNotes[0].body}`.includes("summary write failed"), JSON.stringify(failureNotes));

  // Real-config drift guard (AC 2): the committed devteam/config.json must
  // carry the spec thresholds. DEVTEAM is derived from the module path, not
  // from GV_DEVTEAM_CONFIG, so this reads the REAL config even in sandbox mode.
  const realCfg = readJsonIfExists(join(DEVTEAM, "config.json")) ?? {};
  check(
    "config guard: real config.json sessionInputBreaker = builder/tester 3.0M, pm 1.0M",
    JSON.stringify(realCfg.sessionInputBreaker) === JSON.stringify({ builder: 3000000, tester: 3000000, pm: 1000000 }),
    JSON.stringify(realCfg.sessionInputBreaker),
  );
  check("config guard: real config.json keeps tokenHeavyTurnInput wired (2.5M)", realCfg.tokenHeavyTurnInput === 2500000, JSON.stringify(realCfg.tokenHeavyTurnInput));

  // --stub-only: stop after the decision-layer checks. No LLM turns, so no
  // fresh-session continuation is spawned — safe while a real pipeline turn is
  // live (the full run's continuation IS a real builder agent and would race it).
  if (process.argv.includes("--stub-only")) {
    if (failures > 0) {
      console.error(`\n${failures} stub check(s) FAILED — sandbox kept for forensics: ${sandbox}`);
      process.exit(1); // exits before finally: the sandbox is disposable scratch
    }
    rmSync(sandbox, { recursive: true, force: true });
    console.log("\nAll stub-only input-breaker checks passed (no LLM turns).");
    process.exit(0);
  }

  // ---- 2. REAL controlled run: low threshold (1 token) through the real turn().
  const feature = { id: "F-905", title: "breaker controlled run", kind: "build", milestone: "infra", sessions: {} };
  mkdirSync(join(sandbox, "workspace", "features", "F-905"), { recursive: true });
  writeFileSync(join(sandbox, "workspace", "features", "F-905", "spec.md"), specFor("F-905"), "utf8");
  const result = await turn("builder", feature, TINY_PROMPT, null, "build");
  const logText = sandboxLog();
  const turnLines = logText.match(/→ gv-builder turn \(session: [^)]*\)/g) ?? [];
  check("real trip run: turn completed ok", result.ok === true, JSON.stringify({ ok: result.ok, errorClass: result.errorClass, stderr: `${result.stderr}`.slice(-300) }));
  check("real trip run: breaker trip line in the log", logText.includes("input breaker (builder/build)"), "missing trip line");
  check("real trip run: exactly two model calls (original + fresh continuation)", turnLines.length === 2, JSON.stringify(turnLines));
  check("real trip run: continuation ran in a FRESH session", turnLines.length === 2 && turnLines[1].includes("session: new"), JSON.stringify(turnLines));
  // onFirstSession logs "session <id> recorded" once per fresh session — the
  // FIRST recorded id is the retired deep session, the second the continuation.
  const recordedIds = (logText.match(/session (\S+) recorded/g) ?? []).map((m) => m.replace(/^session /, "").replace(/ recorded$/, ""));
  const firstSessionId = recordedIds[0];
  check(
    "real trip run: first session retired, fresh session stored",
    recordedIds.length === 2 && result.sessionId === recordedIds[1] && result.sessionId !== firstSessionId && feature.sessions.builderSession === result.sessionId,
    JSON.stringify({ recordedIds, stored: feature.sessions.builderSession }),
  );
  const realSummaryPath = join(sandbox, "workspace", "features", "F-905", "input-breaker-summary.md");
  const realSummary = existsSync(realSummaryPath) ? readFileSync(realSummaryPath, "utf8") : "";
  check(
    "real trip run: state summary on disk BEFORE the continuation, naming the retired session",
    realSummary.includes(String(firstSessionId)) && !!firstSessionId && result.sessionId !== firstSessionId,
    JSON.stringify({ recordedIds, summaryHead: realSummary.slice(0, 160) }),
  );
  check("real trip run: incident note recorded", existsSync(join(sandbox, "workspace", "review-notes")) && sandboxLog().includes("review note written"));

  // ---- 3a. production thresholds, decision layer: the real completed turn's
  // reading does not exceed the production limits.
  const prodReading = breakerReading("builder", result.sessionId, { config: { sessionInputBreaker: PRODUCTION_BREAKER } });
  check("production thresholds (decision layer): real turn reading under the 3M builder limit", prodReading !== null && prodReading.input <= prodReading.limit, JSON.stringify(prodReading));

  // ---- 3b. production thresholds, end-to-end: re-spawn self with a
  // production-threshold sandbox config (--real-only child, fresh module load).
  const sandboxB = mkdtempSync(join(tmpdir(), "gv-f032-prod-"));
  const cfgB = sandboxConfig(sandboxB, PRODUCTION_BREAKER, { turnTimeoutMs: 180_000, inactivityTimeoutMs: 90_000 });
  ensureDirs(readJsonIfExists(cfgB));
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--real-only"], {
    encoding: "utf8",
    timeout: 600_000,
    windowsHide: true,
    env: { ...process.env, GV_DEVTEAM_CONFIG: cfgB },
  });
  const childOut = `${child.stdout ?? ""}\n${child.stderr ?? ""}`;
  check("production run (end-to-end): child script passed all its checks", child.status === 0, childOut.slice(-600));

  console.log("\n--- sandbox orchestrator.log (evidence for the build report) ---");
  console.log(logText.trim());
} finally {
  try {
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 1_000 });
  } catch {
    console.log("(note: sandbox cleanup incomplete — a file stayed locked; safe to delete manually)");
  }
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll input-breaker break-checks passed.");
