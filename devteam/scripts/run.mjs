/**
 * Groundwork dev team — orchestrator.
 *
 * Adapted from the Learning Tool Dev Team orchestrator
 * (C:\Users\Joseph\Documents\Projects\learning tool dev team); amendment of
 * 2026-11-30: Learning-Tool-specific references replaced with Groundwork
 * equivalents (design doc: docs/superpowers/specs/2026-11-29-groundwork-design.md).
 *
 * Drives a serialized build→test→review pipeline of OpenCode agents:
 *
 *   planner ──▶ builder ──▶ tester ──▶ PM ──▶ APPROVE ⇒ orchestrator re-verifies
 *      ▲           ▲          │  │      │            gates, then merges (no-ff)
 *      │           └── FAIL ──┘  │      └─ ESCALATE ⇒ halted (human needed)
 *      └── REJECT/respec ◀───────┘
 *
 * Resilience contract:
 *  - All state is on disk (state/state.json, workspace/queue.json, per-feature
 *    dirs). A PC restart loses nothing: --loop reconciles and continues.
 *  - Agent sessions are resumable by session id (opencode run --session), so
 *    rate limits and timeouts resume mid-task instead of restarting.
 *  - Rate limits trigger exponential backoff with jitter (free-tier friendly);
 *    auth/context errors halt for a human.
 *  - Single-instance lockfile; stale locks from killed processes are broken.
 *
 * Usage:
 *   node scripts/run.mjs --once     run until one feature reaches a terminal state
 *   node scripts/run.mjs --loop     run forever (unattended operation)
 *   node scripts/run.mjs --status   print state + queue, exit
 *   node scripts/run.mjs --resume   clear a halt and continue
 *   node scripts/run.mjs --approve <featureId>
 *                                   record the HUMAN's approval of an escalated
 *                                   feature (writes human-approval.json) and
 *                                   resume — the PM verdict is then applied and
 *                                   the orchestrator re-verifies gates + E2E
 *                                   itself before merging
 *   node scripts/run.mjs --reject <featureId> "what must change"
 *                                   record the HUMAN's rejection (writes
 *                                   human-rejection.json) and resume — the
 *                                   feature returns to building with the
 *                                   rejection as the rework brief
 *   node scripts/run.mjs --reset    archive workspace+state and start clean (DANGEROUS)
 */
import {
  loadConfig,
  ensureDirs,
  logLine,
  acquireLock,
  releaseLock,
  heartbeat,
  writeJsonAtomic,
  readJsonIfExists,
} from "./lib/config.mjs";
import { runAgentTurn, backoffMs, killAllChildren, sessionTokens } from "./lib/opencode.mjs";
import { ensureKeepAwake, stopKeepAwake } from "./lib/keepawake.mjs";
import { runGates, gatesSummary, allGatesOk } from "./lib/gates.mjs";
import { buildTokenReport, parseBreakerFirings, renderTokenReportSection } from "./lib/token-report.mjs";
import { ensureWorktree, mergeApprovedFeature, pushOriginMain, gitCmd } from "./lib/worktree.mjs";
import {
  plannerPrompt,
  plannerQueueNudgePrompt,
  plannerRecoveryPrompt,
  builderPrompt,
  builderReworkPrompt,
  testerPrompt,
  testerRerunPrompt,
  pmPrompt,
  nudgeVerdict,
  continuationPrompt,
  optimizerPrompt,
} from "./lib/prompts.mjs";
import { existsSync, mkdirSync, cpSync, rmSync, writeFileSync, readFileSync, readdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL, fileURLToPath } from "node:url";

const args = process.argv.slice(2);
let MODE = args.includes("--loop") ? "loop" : args.includes("--status") ? "status" : args.includes("--resume") ? "resume" : args.includes("--reset") ? "reset" : "once";
const approveIdx = args.indexOf("--approve");
const APPROVE_ID = approveIdx >= 0 ? args[approveIdx + 1] : null;
const rejectIdx = args.indexOf("--reject");
const REJECT_ID = rejectIdx >= 0 ? args[rejectIdx + 1] : null;
const REJECT_REASON = rejectIdx >= 0 ? args.slice(rejectIdx + 2).join(" ").trim() : null;

const config = loadConfig();
ensureDirs(config);
let lastProgressAt = Date.now();
const log = (m) => {
  lastProgressAt = Date.now();
  logLine(config, `[run] ${m}`);
};

// Process watchdog (belt and braces, added 2026-11-06): if this process ever
// freezes — an await that never resolves, a hung child, anything — the
// orchestrator used to sit silently for hours with a stale heartbeat (seen
// live: 10 h frozen mid-turn). Any turn/step logs at least every ~45 min, so
// two hours of total log silence means a freeze: exit nonzero and let the
// run.cmd watchdog restart us within 60 s.
const WATCHDOG_SILENCE_MS = 2 * 60 * 60_000;
setInterval(() => {
  // A live agent turn refreshes heartbeat.json every poller tick (the live()
  // callback in turn()), so a fresh heartbeat counts as activity — otherwise
  // a legitimate 2 h tester turn (zero log lines while it works) would be
  // force-exited exactly when raising the turn cap to 2 h (2026-11-09).
  // A frozen process (PC standby, hung child) stops refreshing BOTH, so the
  // freeze is still caught when heartbeat AND log are both stale.
  let hbAgeMs = Infinity;
  try {
    const hb = readJsonIfExists(join(config.state, "heartbeat.json"));
    if (hb?.at) hbAgeMs = Date.now() - Date.parse(hb.at);
  } catch {
    /* stale is the safe reading */
  }
  if (Date.now() - lastProgressAt > WATCHDOG_SILENCE_MS && hbAgeMs > WATCHDOG_SILENCE_MS) {
    const silentMin = Math.round((Date.now() - lastProgressAt) / 60_000);
    logLine(config, `[run] WATCHDOG: no pipeline activity for ${silentMin} min — force-exiting; run.cmd will restart the pipeline.`);
    try {
      // Total silence of this length is almost always PC sleep (all timers
      // freeze during standby; everything fires at once on wake — seen live
      // 2026-11-07: 326 min of sleep, recovery the moment the human woke the
      // machine). Write the note so the dashboard/review queue shows why.
      writeReviewNote(
        "watchdog",
        `Pipeline silent ${silentMin} min — watchdog restarted it`,
        `Reason: no orchestrator activity for ${silentMin} min (watchdog limit: 120 min).\n\nMost likely cause: the PC entered standby (timers freeze during sleep; the watchdog fires on wake). Since 2026-11-07 the orchestrator runs a keep-awake helper, so this should no longer happen while the pipeline runs — if it does, the helper must have died; check state/keep-awake.json.\n\nAction: none — the pipeline self-recovered by restart. The in-flight feature resumes from its preserved agent session.`,
      );
    } catch {
      /* note is best effort — the restart matters more */
    }
    killAllChildren();
    process.exit(1);
  }
}, 5 * 60_000).unref();

// ---------------------------------------------------------------- state

const statePath = join(config.state, "state.json");

// A merge failure at an unchanged branch head is retried mechanically at most
// this many times. After that the pipeline hard-stops with exact remediation
// instead of re-running PM/gates/E2E or parking forever (the F-045 loop: 8
// identical cycles on an uncommitted AGENTS.md amendment).
const MAX_MERGE_ATTEMPTS = 3;

function loadState() {
  return (
    readJsonIfExists(statePath, null) ?? {
      halted: null,
      cyclesDone: 0,
      featuresDone: 0,
      featuresSinceOptimizer: 0,
      startedAt: new Date().toISOString(),
    }
  );
}

const saveState = (s) => writeJsonAtomic(statePath, s);

/**
 * Save a possibly-stale in-memory state object WITHOUT clobbering volatile
 * fields that other paths wrote to disk while this object was in memory —
 * halt() (halted), the park ladder (failStreak/parkUntil), and
 * recordTurnTokens/grantAccount (grant, tokSeen, tokenLog,
 * tokensSinceOptimizer) all load-save fresh mid-turn. A whole-file saveback
 * of a cycle-start copy reverts them (wipe class seen live: halted,
 * 2026-11-06; grant epoch stayed null through many turns, 2026-11-14).
 * `skip` lists fields THIS call site sets deliberately immediately before
 * saving — those must keep the in-memory value.
 */
function saveStateMerged(s, skip = []) {
  try {
    const disk = loadState();
    for (const f of [
      "halted",
      "failStreak",
      "parkUntil",
      "plannerBlockedUntil",
      "grant",
      "tokSeen",
      "tokenLog",
      "tokensSinceOptimizer",
      "plannerSession",
      "verdictMiss", // F-044 (PROP-22): mid-flow verdict-miss records, same wipe class as tokenLog
    ]) {
      if (skip.includes(f) || !(f in disk)) continue;
      s[f] = disk[f];
    }
  } catch {
    /* merge is best-effort; a plain save beats a crash */
  }
  saveState(s);
}

const queuePath = join(config.workspace, "queue.json");

function loadQueue() {
  return readJsonIfExists(queuePath, { updatedAt: null, features: [] });
}

function saveQueue(q) {
  // MERGE with disk before writing — never saveback a stale copy. Agent turns
  // (the planner) write queue.json themselves DURING a turn while this process
  // holds an older in-memory copy; a whole-file saveback then reverts their
  // write (seen live 2026-11-08/09: the planner's F-009..F-017 queue was
  // reverted 5× by this process's own session-recording saveback, seconds
  // after each write, costing a full night of M5 planning — streak 12).
  // Rules: disk features absent from memory are PRESERVED (a planner turn's
  // newly queued features survive); for shared ids the in-memory update wins
  // (status/reworks transitions); disk-only top-level fields (plannerNote)
  // ride along; disk order is preserved, new features append at the end.
  let disk = null;
  try {
    disk = readJsonIfExists(queuePath, null);
  } catch {
    disk = null; // unreadable disk copy — write the in-memory state
  }
  const memById = new Map((q.features ?? []).map((f) => [f.id, f]));
  const merged = [];
  const seen = new Set();
  for (const f of disk?.features ?? []) {
    seen.add(f.id);
    merged.push(memById.get(f.id) ?? f);
  }
  for (const f of q.features ?? []) {
    if (!seen.has(f.id)) merged.push(f);
  }
  q.features = merged;
  if (disk) {
    for (const [k, v] of Object.entries(disk)) {
      if (k !== "features" && k !== "updatedAt" && !(k in q)) q[k] = v;
    }
  }
  q.updatedAt = new Date().toISOString();
  writeJsonAtomic(queuePath, q);
}

const featureDir = (feature) => join(config.workspace, "features", feature.id);
const readFileIfExists = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- incident notes

/**
 * Write (or append to today's) incident note under workspace\review-notes\.
 * These notes exist so the human and the PM can review what went wrong and
 * what the system did about it — without anyone having to intervene. The PM
 * reads the latest note before each review; the dashboard surfaces them.
 */
function writeReviewNote(kind, title, body) {
  try {
    const dir = join(config.workspace, "review-notes");
    mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const file = join(dir, `${day}-${kind}.md`);
    const stamp = new Date().toISOString();
    const entry = `## ${stamp} — ${title}\n\n${body}\n\n`;
    if (existsSync(file)) {
      writeFileSync(file, readFileIfExists(file) + "\n" + entry, "utf8");
    } else {
      writeFileSync(file, `# Incident notes: ${kind} (started ${day})\n\n${entry}`, "utf8");
    }
    log(`  review note written: ${file}`);
    return file;
  } catch (err) {
    log(`  failed to write review note: ${err?.message ?? err}`);
    return null;
  }
}

/** Last incident note of a kind, or null. Feeds recovery prompts. */
function latestReviewNote(kind) {
  try {
    const dir = join(config.workspace, "review-notes");
    const files = readdirSync(dir).filter((f) => f.endsWith(`-${kind}.md`)).sort();
    const file = files.at(-1);
    return file ? readFileIfExists(join(dir, file)) : null;
  } catch {
    return null;
  }
}


/**
 * F-051 (PROP-29): the MORNING-REVIEW "Token cost rollup" section lines.
 * Reads the state's capped tokenLog (<=50 entries) plus every recorded
 * input-breaker review note (the firing evidence the PROP-24 staleness
 * detector needs), then renders the pure rollup from ./lib/token-report.mjs.
 * Read-only and best-effort: a rollup failure must never break
 * MORNING-REVIEW generation, so any error degrades to a one-line apology
 * (same pattern as writeReviewNote's failure path).
 */
function tokenRollupSection(state) {
  try {
    const notesDir = join(config.workspace, "review-notes");
    let noteTexts = [];
    try {
      noteTexts = readdirSync(notesDir)
        .filter((f) => f.endsWith("-input-breaker.md"))
        .map((f) => readFileSync(join(notesDir, f), "utf8"));
    } catch {
      /* no review-notes dir yet -- no recorded firings */
    }
    const report = buildTokenReport(state?.tokenLog ?? [], {
      thresholds: config.sessionInputBreaker,
      // tokenLog.agent is the agent NAME (recordTurnTokens stores agentId =
      // config.agents[role] ?? role); thresholds and breaker-note firings are
      // keyed by ROLE. Bridge the namespaces or the PROP-24 detector is dead.
      agentToRole: Object.fromEntries(
        Object.entries(config.agents ?? {}).map(([role, name]) => [name, role]),
      ),
      breakerFirings: parseBreakerFirings(noteTexts),
    });
    return renderTokenReportSection(report);
  } catch (err) {
    return ["", "## Token cost rollup (PROP-29, F-051)", "", `- (unavailable: ${err?.message ?? err})`];
  }
}

// ---------------------------------------------------------------- startup self-attestation (F-056, PROP-42)

/** Keep the last N startup records (the F-056 spec picks N=10). */
const STARTUP_RECORDS_KEPT = 10;

/** sha256 of a Buffer, lowercase hex (the F-056 attestation comparison). */
function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * F-056 (PROP-42, PROP-24 steps 2-3): startup self-attestation.
 * On every orchestrator start, hash the EXECUTING copy of this script and the
 * merged repo copy (devteam/worktree/devteam/scripts/run.mjs) and record both
 * plus a matchesRepo boolean in state/orchestrator-startup.json — one record
 * per start, last 10 kept. Size+hash based, never mtime (mtime flapped in the
 * 2026-12-03 partial re-sync evidence). A missing repo copy is logged as
 * repoCopyMissing and recorded with matchesRepo null — never guessed.
 * Warn-only: this NEVER refuses to start (deliverable 3); it does not replace
 * PROP-24 step 1 (human re-sync + restart), which stays on the human lane.
 * Context follows the getVerdict injection pattern; tests pass temp paths.
 */
export function attestOrchestratorStart(context = {}) {
  const cfg = context.config ?? config;
  const logFn = context.log ?? log;
  const executingPath = context.executingPath ?? fileURLToPath(import.meta.url);
  const repoPath = context.repoPath ?? join(cfg.tree, "devteam", "scripts", "run.mjs");
  const recordsPath = context.recordsPath ?? join(cfg.state, "orchestrator-startup.json");
  const executing = readFileSync(executingPath); // we ARE the executing copy — it must exist
  const record = {
    at: context.at ?? new Date().toISOString(),
    executingPath,
    executingBytes: executing.length,
    executingSha256: sha256Hex(executing),
  };
  if (!existsSync(repoPath)) {
    // No baseline to compare against: record the miss, never guess hashes.
    record.repoPath = repoPath;
    record.repoCopyMissing = true;
    record.matchesRepo = null;
    logFn(`repoCopyMissing: no repo copy at ${repoPath} — startup self-attestation has no baseline.`);
  } else {
    const repo = readFileSync(repoPath);
    record.repoPath = repoPath;
    record.repoBytes = repo.length;
    record.repoSha256 = sha256Hex(repo);
    record.matchesRepo = record.executingBytes === record.repoBytes && record.executingSha256 === record.repoSha256;
  }
  const records = readJsonIfExists(recordsPath, []);
  writeJsonAtomic(recordsPath, [...(Array.isArray(records) ? records : []), record].slice(-STARTUP_RECORDS_KEPT));
  return record;
}

/** F-056: the most recent startup record, or null (missing/corrupt file). */
export function latestStartupRecord(recordsPath = join(config.state, "orchestrator-startup.json")) {
  const records = readJsonIfExists(recordsPath, []);
  if (!Array.isArray(records)) return null;
  return records.at(-1) ?? null;
}

/**
 * F-056: the stale-orchestrator defect line for the report lane, or null.
 * Exact matchesRepo false only — a missing baseline (repoCopyMissing, matchesRepo
 * null) produces no defect line (never guess).
 */
export function staleOrchestratorDefectLine(record) {
  if (record?.matchesRepo !== false) return null;
  return `executing orchestrator ${record.executingBytes} B ≠ repo ${record.repoBytes} B; breakers inactive`;
}

/**
 * F-056 (PROP-42) deliverable 2: at the phase boundary (before spawning a new
 * feature session), append ONE defect line to the existing report lane (F-051's
 * MORNING-REVIEW rollup carrier). WARN-ONLY: the mismatch's only effects are a
 * log line and the report line — there is deliberately no exit/refusal/halt
 * path (deliverable 3). writeMorningReview re-injects the line on regeneration
 * (below), so the flag survives the next milestone rewrite.
 */
export function flagStaleOrchestrator(context = {}) {
  const cfg = context.config ?? config;
  const logFn = context.log ?? log;
  const record = context.record ?? latestStartupRecord();
  const line = staleOrchestratorDefectLine(record);
  if (!line) return null;
  logFn(`STALE ORCHESTRATOR (F-056, PROP-42): ${line}`);
  try {
    const reportPath = join(cfg.devteam, "MORNING-REVIEW.md");
    if ((context.exists ?? existsSync)(reportPath)) {
      (context.append ?? ((p, t) => appendFileSync(p, t, "utf8")))(
        reportPath,
        `\n- ORCHESTRATOR STALENESS (F-056, PROP-42): ${line}\n`,
        "utf8",
      );
    }
  } catch (err) {
    logFn(`  stale-orchestrator report append failed (best effort): ${err?.message ?? err}`);
  }
  return line;
}

/** Regenerate MORNING-REVIEW.md in the devteam root after every milestone of progress. */
function writeMorningReview(state, extraNote) {
  const q = loadQueue();
  const lines = [];
  lines.push(`# MORNING REVIEW — generated ${new Date().toISOString()}`);
  lines.push("");
  if (extraNote) lines.push(`> ${extraNote}`, "");
  lines.push(`## Pipeline status: ${state.halted ? `HALTED — ${state.halted.kind}` : "running"}`);
  if (state.halted) {
    lines.push(`- Reason: ${state.halted.reason}`);
    lines.push(`- Halted at: ${state.halted.at}`);
    lines.push(`- Resume after reviewing: \`node scripts\\run.mjs --resume\``);
  }
  lines.push(`- Features completed & merged into devteam/main: ${state.featuresDone}`);
  lines.push(`- Orchestrator cycles this install: ${state.cyclesDone}`);
  lines.push("");
  lines.push("## Feature queue");
  if (q.features.length === 0) lines.push("- (empty — planner has not produced a queue)");
  for (const f of q.features) {
    lines.push(`- **${f.id}** [${f.status}] ${f.title}${f.nextStageOk ? " · stage-gate: next milestone OK" : ""}`);
  }
  lines.push("");
  lines.push("## Handoff documents to read (in this order)");
  for (const f of [...q.features].reverse()) {
    const dir = featureDir(f);
    for (const [label, file] of [
      ["PM verdict", "pm-verdict.json"],
      ["Test report", "test-report.md"],
      ["Build report", "build-report.md"],
      ["Spec", "spec.md"],
    ]) {
      const p = join(dir, file);
      if (existsSync(p)) lines.push(`- ${f.id} ${label}: \`${p}\``);
    }
  }
  lines.push("");
  lines.push("## Human-only artifacts");
  lines.push(`- E2E report: \`${join(config.state, "e2e-latest.json")}\``);
  lines.push(`- Screenshots (NEVER paste into an LLM — the API is text-only): \`${join(config.state, "screenshots")}\``);
  lines.push(`- Orchestrator log: \`${join(config.state, "logs", "orchestrator.log")}\``);
  lines.push(`- Last agent errors: \`${join(config.state, "logs")}\``);
  const notesDir = join(config.workspace, "review-notes");
  try {
    const notes = readdirSync(notesDir).filter((f) => f.endsWith(".md")).sort();
    if (notes.length) {
      lines.push(`- Pipeline incident notes (PM + human review): \`${notesDir}\` — ${notes.length} note(s), latest: ${notes.at(-1)}`);
    }
  } catch {
    /* no notes yet */
  }
  // F-051 (PROP-29): token cost accounting rollup over the capped tokenLog.
  lines.push(...tokenRollupSection(state));
  // F-056 (PROP-42): the stale-executing-orchestrator defect line rides the
  // F-051 rollup carrier, so a regeneration never silently drops the flag
  // set at the phase boundary (deliverable 2).
  const staleLine = staleOrchestratorDefectLine(latestStartupRecord());
  if (staleLine) lines.push(`- ORCHESTRATOR STALENESS (F-056, PROP-42): ${staleLine}`, "");
  lines.push("");
  lines.push("## Promote reviewed work into your repo");
  lines.push("```cmd");
  lines.push(`cd /d "${config.repo}"`);
  lines.push("git checkout main && git merge devteam/main");
  lines.push("```");
  lines.push("Merges are --no-ff: `git revert -m 1 <merge-commit>` undoes any provisional approval you disagree with.");
  lines.push("");
  writeFileSync(join(config.devteam, "MORNING-REVIEW.md"), lines.join("\n"), "utf8");
}

// ---------------------------------------------------------------- turns

let backoffLevel = 0;

/**
 * Grant-epoch accounting (2026-11-13): the human's keys each carry a
 * ~100M-token grant and dahl exposes no remaining-quota query, so usage is
 * tracked locally against the CURRENT epoch (one key generation). Each
 * session's last-seen cumulative sits in s.tokSeen; a turn contributes the
 * delta, so resumed sessions count only new burn and instant-402 probe turns
 * count nothing. The epoch resets when a turn succeeds while
 * s.grant.exhaustedAt is set (key topped up or grant window reset);
 * tokSeen deliberately SURVIVES the reset so a session spanning the boundary
 * contributes only its post-reset burn.
 */
function grantAccount(s, sessionId, t) {
  if (!sessionId || !t) return;
  s.tokSeen ??= {};
  const seen = s.tokSeen[sessionId] ?? {};
  const dIn = Math.max(0, (t.input ?? 0) - (seen.input ?? 0));
  const dOut = Math.max(0, (t.output ?? 0) - (seen.output ?? 0));
  const dRe = Math.max(0, (t.reasoning ?? 0) - (seen.reasoning ?? 0));
  s.tokSeen[sessionId] = { input: t.input ?? 0, output: t.output ?? 0, reasoning: t.reasoning ?? 0 };
  // Cap the per-session table: drop the oldest (long-finished) sessions'
  // baselines if it grows past 400 — active sessions are always the newest
  // entries, so a live session's delta is never miscounted.
  const seenIds = Object.keys(s.tokSeen);
  if (seenIds.length > 400) {
    for (const k of seenIds.slice(0, seenIds.length - 300)) delete s.tokSeen[k];
  }
  if (!s.grant || s.grant.exhaustedAt) {
    if (s.grant?.exhaustedAt) {
      log("  grant epoch reset — new key/grant window; token accounting restarted");
    }
    s.grant = { startedAt: new Date().toISOString(), in: 0, out: 0, reasoning: 0, exhaustedAt: null };
  }
  s.grant.in += dIn;
  s.grant.out += dOut;
  s.grant.reasoning += dRe;
}

// ---------------------------------------------------------------- tokenLog sidecar (F-069, PROP-47)

/** The append-only tokenLog sidecar: one JSON line per recorded turn. */
const tokenLogPath = join(config.state, "tokenLog.jsonl");

function appendTokenLogLine(entry) {
  appendFileSync(tokenLogPath, `${JSON.stringify(entry)}\n`, "utf8");
}

/**
 * F-069 (PROP-47): append one turn record to the append-only tokenLog
 * sidecar (state/tokenLog.jsonl — one self-contained JSON line per turn,
 * the same shape as the state.json tokenLog entry). Appends never rewrite
 * existing lines, so two interleaved read-modify-writes can never lose an
 * already-recorded turn — the failure the state.json tokenLog window
 * cannot survive (it is read, trimmed, and rewritten whole between turns;
 * the ledger's PROP-47 row records the under-counted rollups). Any window
 * reconstructs by scanning the lines: the file never shrinks, so its
 * cumulative totals only ever grow — no read-back stamp that could
 * time-of-check the race. Legacy states (no sidecar yet) start the file on
 * the first recorded turn (deliverable 4). Best-effort: a sidecar failure
 * never breaks the state.json recording above it. Injectable
 * `context.appendTokenLog` follows the breakerReading pattern so tests
 * simulate the file in memory.
 */
function appendTokenRecord(entry, context = {}) {
  try {
    (context.appendTokenLog ?? appendTokenLogLine)(entry);
  } catch {
    /* the sidecar is best-effort */
  }
}

/**
 * Attribute a finished turn's token usage (cumulative for its session) to the
 * team's ledger in state.json. Feeds the dashboard, the optimizer's token
 * economy analysis, the heavy-turn incident threshold, and the grant panel.
 * F-032: tokenHeavyTurnInput below is the post-hoc incident-NOTE threshold
 * (observability); the protective within-session input breaker is the
 * separate sessionInputBreaker config — independent mechanisms, both wired.
 * F-055 (PROP-31 + PROP-37): the record also carries the per-request
 * observability fields sumSessionUsage computes (requestCount,
 * maxRequestInput, cachedInput) — session-cumulative exactly like
 * input/output/reasoning, spread onto the tokenLog entry in one place.
 * F-069 (deliverable 3): the record carries `sessionContinuity`
 * ("fresh" | "continued") when the caller knows it — PROP-48's fix is
 * auditable from the data; unknown stays absent, never recorded as "fresh".
 * F-069 (deliverable 1): the same record is appended to the append-only
 * tokenLog sidecar — the monotonic record the capped window cannot be.
 * F-070 (PROP-55 + PROP-50 + PROP-53): the record carries `turnKind`
 * ("normal" | "retry" | "nudge" | "breaker-continuation" — classified by the
 * caller where the paths are already distinguished) and `durationMs` (the
 * recorded attempt's wall-clock ms). Both stay absent when the caller does
 * not know them — legacy tolerance, never a guessed value.
 * Injectable `context` (sessionTokens/loadState/saveState/log/writeReviewNote)
 * follows the breakerReading pattern so tests drive the recording without the
 * real API; legacy tokenLog entries (without the new fields) pass through the
 * cap-and-append untouched, and a legacy-shaped usage (no new fields) records
 * unbroken with the fields simply absent.
 */
export function recordTurnTokens(agentId, featureId, phase, sessionId, context = {}) {
  try {
    const t = (context.sessionTokens ?? sessionTokens)(sessionId);
    if (!t) return;
    const s = (context.loadState ?? loadState)();
    const entry = { at: new Date().toISOString(), agent: agentId, feature: featureId, phase, ...t };
    if (context.sessionContinuity) entry.sessionContinuity = context.sessionContinuity;
    // F-070: turnKind stamps only a non-empty string (the caller's
    // classification); durationMs stamps only a finite number — 0 is a valid
    // reading, NaN/string stay absent (tolerated as unknown downstream).
    if (typeof context.turnKind === "string" && context.turnKind !== "") entry.turnKind = context.turnKind;
    if (typeof context.durationMs === "number" && Number.isFinite(context.durationMs)) entry.durationMs = context.durationMs;
    s.tokenLog = [...(s.tokenLog ?? []).slice(-49), entry];
    s.tokensSinceOptimizer = (s.tokensSinceOptimizer ?? 0) + t.input + t.output;
    grantAccount(s, sessionId, t);
    (context.saveState ?? saveState)(s);
    appendTokenRecord(entry, context);
    const heavy = (config.tokenHeavyTurnInput ?? 2_500_000);
    if (t.input >= heavy) {
      (context.writeReviewNote ?? writeReviewNote)(
        "token-heavy",
        `${agentId}/${featureId} ${phase} session reached ${(t.input / 1e6).toFixed(1)}M input tokens`,
        `Session ${sessionId} (cumulative for its turns) consumed ${t.input} input / ${t.output} output tokens.\nThe optimizer should root-cause this in its next pass (prompt size, re-reading, turn length).`,
      );
    }
    const reqNote = Number.isFinite(t.requestCount) ? `, ${t.requestCount} req` : "";
    (context.log ?? log)(`  tokens (${agentId}/${phase}, session cumulative): in ${t.input}, out ${t.output}${reqNote}`);
  } catch {
    /* token accounting is best-effort */
  }
}

// ---------------------------------------------------------------- input breaker (F-032)

/**
 * F-032 (PROP-13, folds PROP-7): the within-session input breaker. After each
 * completed model call, turn() reads the session's cumulative input (the
 * sessionTokens API read, with s.tokSeen as the fallback when the API is
 * unavailable) and retires the session when it EXCEEDS the role's configured
 * threshold: the turn's remaining loop stops and the turn finishes via one
 * continuationPrompt in a FRESH session seeded with a short written state
 * summary. Thresholds live in config.json's sessionInputBreaker (builder
 * 3.0M / tester 3.0M / pm 1.0M — validated against the F-020 tokenLog
 * distribution, see F-032's build report); roles without a key (planner,
 * optimizer) never trip. A trip is NOT a verdict, approval, or failure: the
 * continuation's result is processed exactly like the original call's, and
 * verdict/rework/maxReworks semantics are untouched. The breaker is the
 * protective stop; tokenHeavyTurnInput above stays the post-hoc incident-note
 * threshold (for pm the breaker fires first: 1.0M < 2.5M).
 *
 * Injectable `context` (config/log/sessionTokens/loadState) follows the
 * getVerdict pattern so test-input-breaker.mjs can drive this without the
 * real API.
 */
export function breakerReading(agent, sessionId, context = {}) {
  const cfg = context.config ?? config;
  const limit = cfg.sessionInputBreaker?.[agent];
  if (!limit || !sessionId) return null;
  const t = (context.sessionTokens ?? sessionTokens)(sessionId);
  if (t) return { input: t.input ?? 0, output: t.output ?? 0, limit };
  try {
    const seen = (context.loadState ?? loadState)().tokSeen?.[sessionId];
    if (seen?.input) return { input: seen.input, output: seen.output ?? 0, limit };
  } catch {
    /* best effort */
  }
  return null;
}

/**
 * Retire a breaker-tripped session and return the fresh-session continuation
 * prompt, or null when the breaker does not apply. The state summary is
 * written into the feature's handoff dir BEFORE this returns, so the
 * continuation re-establishes everything from git and the workspace files
 * (a trip mid-build cannot corrupt feature state — the summary is on disk
 * before the continuation session starts).
 */
export function inputBreakerContinuation(agent, phase, feature, sessions, key, sessionId, context = {}) {
  const reading = breakerReading(agent, sessionId, context);
  if (!reading || reading.input <= reading.limit) return null;
  const cfg = context.config ?? config;
  const logFn = context.log ?? log;
  const dir = featureDir(feature);
  let summaryFile = null;
  try {
    mkdirSync(dir, { recursive: true });
    summaryFile = join(dir, "input-breaker-summary.md");
    writeFileSync(
      summaryFile,
      [
        `# Input-breaker state summary — ${feature.id ?? "(no feature id)"} / ${phase}`,
        ``,
        `Written ${new Date().toISOString()} by the orchestrator (F-032 within-session input breaker, PROP-13).`,
        `The ${agent} session ${sessionId} was retired at ${reading.input} input / ${reading.output} output tokens (threshold ${reading.limit}).`,
        ``,
        `Durable state is all on disk — re-establish from here and finish the task from where the previous session stopped; do not redo completed work:`,
        `- git status and git log on the feature branch show what was already committed.`,
        `- Spec: ${join(dir, "spec.md")}`,
        `- Handoff files in this folder (some may not exist yet): build-report.md, test-report.md, test-verdict.json, pm-verdict.json.`,
      ].join("\n") + "\n",
      "utf8",
    );
  } catch (err) {
    logFn(`  input breaker: failed to write state summary: ${err?.message ?? err}`);
    summaryFile = null;
  }
  logFn(
    `  input breaker (${agent}/${phase}): session ${sessionId} retired at ${(reading.input / 1e6).toFixed(2)}M input (threshold ${(reading.limit / 1e6).toFixed(1)}M) — continuing in a fresh session`,
  );
  (context.writeReviewNote ?? writeReviewNote)(
    "input-breaker",
    `${agent}/${phase} session retired by the input breaker at ${(reading.input / 1e6).toFixed(2)}M input (threshold ${(reading.limit / 1e6).toFixed(1)}M)`,
    `Session ${sessionId} (cumulative for its turns) exceeded the role threshold and is retired; the turn continues in a fresh session seeded with the state summary${summaryFile ? ` at ${summaryFile}` : " (summary write failed — git and the feature folder carry the state)"}.`,
  );
  delete sessions[key];
  try {
    if (queue) (context.saveQueue ?? saveQueue)(queue);
  } catch {
    /* queue saveback is best effort — the in-memory retirement is done */
  }
  let prompt = continuationPrompt(
    cfg,
    `the previous session hit the within-session input breaker (${(reading.input / 1e6).toFixed(2)}M cumulative input ≥ threshold) and was retired; all durable state must come from git and the workspace files`,
  );
  if (summaryFile) {
    prompt += `\n\nA state summary written by the orchestrator is at ${summaryFile} — read it FIRST, then finish the task from where the previous session stopped. Do not redo completed work.`;
  }
  return prompt;
}

/**
 * F-069 (PROP-48): the session id a phase start runs in — ALWAYS
 * previousSessionId or null. The removed `sessions[key]` fallback handed a
 * phase a previous phase's session id (a re-test resumed the first test's
 * session; a restarted phase resumed its dead predecessor), so
 * fresh-per-phase never actually held and turns re-paid full context — the
 * measured >=2M-input cause. The explicit previousSessionId (the F-044
 * verdict-nudge continuation, the planner queue nudge) is the one legitimate
 * in-session continuation. Pure and exported so the no-fallback contract is
 * testable in isolation.
 */
export function phaseStartSession(previousSessionId) {
  return previousSessionId ?? null;
}

async function sleepInterruptible(ms) {
  const step = 15_000;
  let waited = 0;
  while (waited < ms) {
    heartbeat(config, { sleeping: true, wakesAt: new Date(Date.now() + ms - waited).toISOString() });
    await new Promise((r) => setTimeout(r, Math.min(step, ms - waited)));
    waited += step;
  }
}

/**
 * Run one agent turn with resilient retry. Returns { ok, sessionId, text }.
 * Retries resume the SAME session (no duplicated side effects); rate limits
 * back off exponentially; auth/context errors halt the pipeline for a human.
 * Exported for test-input-breaker.mjs (F-032's controlled breaker run).
 * F-069 (PROP-48): a phase starts fresh — the sessions[key] fallback is
 * gone (phaseStartSession); the persisted ids below are observability only.
 */
export async function turn(agent, feature, prompt, previousSessionId, phase) {
  const agentId = config.agents[agent] ?? agent;
  const sessions = feature.sessions ?? (feature.sessions = {});
  const key = `${agent}Session`;
  // F-069 (PROP-48): a phase starts fresh — previousSessionId is the whole
  // resolution. The old `sessions[key]` fallback handed a phase a previous
  // phase's session id (a re-test resumed the first test's session; a
  // restarted phase resumed its dead predecessor), so fresh-per-phase never
  // actually held and turns re-paid full context — the measured >=2M-input
  // cause. Explicit in-session continuations (the F-044 verdict nudge, the
  // planner queue nudge) pass previousSessionId — the one legitimate
  // continuation, preserved.
  let sessionId = phaseStartSession(previousSessionId);
  // F-069 (deliverable 3): how the RECORDED session started — fresh, or
  // continued from an explicit in-session continuation. Stamped onto the
  // tokenLog entry so PROP-48's fix is auditable from the data.
  let continuity = sessionId ? "continued" : "fresh";
  let errorsSeen = 0;
  let resumeCount = 0;
  let contextRetries = 0;
  // F-032: at most ONE breaker continuation per turn — the fresh session
  // starts near-empty, so a second trip can only mean the turn itself is
  // unbounded; the normal retry/halt ladder then applies to it unchanged.
  let breakerContinuations = 0;

  /** F-032: trip the input breaker once — retire the session, continue fresh. */
  const tripOrContinue = (sid) => {
    if (breakerContinuations >= 1) return false;
    const trip = inputBreakerContinuation(agent, phase, feature, sessions, key, sid);
    if (!trip) return false;
    breakerContinuations++;
    sessionId = null; // the continuation MUST be a fresh session
    continuity = "fresh"; // ...and it records as one (F-069 deliverable 3)
    prompt = trip;
    return true;
  };

  for (let attempt = 1; ; attempt++) {
    if (attempt > 1) {
      log(`  retry #${attempt - 1} for ${agentId} (${feature.id}/${phase})`);
    }
    heartbeat(config, { action: `${feature.id}/${phase}`, agent: agentId, at: new Date().toISOString(), sleeping: false });
    // Liveness heartbeat every poller tick so the dashboard's "no heartbeat"
    // alert reflects the PROCESS being dead, not a long-running turn.
    const live = () =>
      heartbeat(config, { action: `${feature.id}/${phase}`, agent: agentId, at: new Date().toISOString(), sleeping: false });
    log(`  → ${agentId} turn (session: ${sessionId ?? "new"})…`);

    // Record the session id the moment it is known. F-069 (PROP-48): the
    // persisted id is observability only — the rework retirement log and
    // post-mortems read it; nothing resumes from it (a restarted phase
    // starts fresh by design). Mid-turn retries still resume the SAME
    // session through the local variable.
    const onFirstSession = (evt) => {
      if (!sessionId && evt.sessionID) {
        sessionId = evt.sessionID;
        sessions[key] = sessionId;
        if (queue) saveQueue(queue);
        log(`  session ${sessionId} recorded`);
      }
    };

    const result = await runAgentTurn({
      config,
      agent: agentId,
      prompt,
      sessionId,
      turnTimeoutMs: config.turnTimeoutMs,
      inactivityTimeoutMs: config.inactivityTimeoutMs,
      onEvent: onFirstSession,
      onLiveness: live,
    });

    if (result.sessionId) {
      sessionId = result.sessionId;
      sessions[key] = result.sessionId;
      if (queue) saveQueue(queue);
    }

    if (result.ok) {
      backoffLevel = 0;
      log(`  ✓ ${agentId} finished in ${Math.round(result.durationMs / 1000)}s`);
      // F-069 (deliverable 3): the turn's session continuity rides along so
      // PROP-48's fresh-per-phase fix is auditable from the tokenLog data
      // (feeds F-070's replay-tax line).
      // F-070 (deliverable 1): the turn's kind — the replay shape the rollups
      // separate. Precedence: a breaker continuation reshaped the turn (the
      // dominant fact), then the nudge phase (known up front, PROP-50's
      // flag), then any attempt > 1 (the retry ladder: same-session resume,
      // context fresh-retry, rate limit, network). durationMs is the
      // recorded attempt's wall-clock — the number the ✓ log line above
      // already prints; earlier failed attempts of this turn() call are
      // covered by the turnKind, not this number.
      const turnKind =
        breakerContinuations > 0 ? "breaker-continuation" : phase.endsWith("-nudge") ? "nudge" : attempt > 1 ? "retry" : "normal";
      recordTurnTokens(agentId, feature.id ?? feature, phase, result.sessionId, {
        sessionContinuity: continuity,
        turnKind,
        durationMs: result.durationMs,
      });
      // F-032 (PROP-13): after each completed model call, check the
      // within-session input breaker. A trip retires the deep session and
      // finishes the turn via one fresh-session continuation, whose result is
      // then processed exactly like this call's.
      if (tripOrContinue(result.sessionId)) continue;
      return { ok: true, sessionId: result.sessionId, text: result.text };
    }

    const cls = result.errorClass;
    log(`  ✗ ${agentId} failed (${cls}) after ${Math.round(result.durationMs / 1000)}s`);
    const outputTail = `${result.text}\n${result.stderr}`.slice(-2000);
    writeFileSync(join(config.state, "logs", `last-error-${agent}.txt`), outputTail, "utf8");
    // Failed turns burn tokens too (dahl can chew context for minutes before
    // dying with ECONNRESET/timeout) — account quietly so the grant panel
    // stays honest; the burn lands in tokenLog only on the next success.
    if (result.sessionId) {
      try {
        const s = loadState();
        grantAccount(s, result.sessionId, sessionTokens(result.sessionId));
        saveState(s);
      } catch {
        /* best effort */
      }
    }

    if (cls === "auth") {
      await halt(`Auth error from the LLM provider during ${agent}/${feature.id}. A human must check API keys/credentials.`, "auth");
      return { ok: false, fatal: true };
    }
    if (cls === "quota") {
      // The provider grant is spent. Retrying now is pointless (instant 402,
      // zero tokens burned but zero progress) — halt; the loop-mode ladder
      // parks for an hour and auto-resumes, so a resettable free-tier grant
      // recovers with no human input. Stamp the grant epoch as exhausted so
      // the dashboard shows "waiting for reset/top-up" and the first success
      // afterwards starts a fresh epoch.
      try {
        const s = loadState();
        s.grant ??= { startedAt: new Date().toISOString(), in: 0, out: 0, reasoning: 0, exhaustedAt: null };
        s.grant.exhaustedAt = new Date().toISOString();
        saveState(s);
      } catch {
        /* best effort */
      }
      await halt(`LLM provider token grant exhausted (402) during ${agent}/${feature.id}. The pipeline parks briefly and auto-retries every ~10 min; if the grant does not reset on its own, a human must top it up or switch providers.`, "quota");
      return { ok: false, fatal: true };
    }
    // F-032 (PROP-13): the breaker guards the failure paths too — a deep
    // session must not absorb another same-session resume (timeout,
    // inactivity, rate limit, network). The trip replaces the remaining
    // same-session ladder with one fresh-session continuation. Auth and
    // quota above are unconditional halts and are never preempted.
    if (tripOrContinue(result.sessionId)) continue;
    if (cls === "context") {
      // One fresh-session retry per turn(), tracked SEPARATELY from
      // resumeCount: a prior inactivity/timeout resume must not consume the
      // context retry (seen live 2026-11-09, F-011: inactivity → resume →
      // context hit went straight to halt because resumeCount was 1, costing
      // a restart + recovery turn that then did exactly the fresh-session
      // retry this branch exists for).
      if (contextRetries < 1) {
        contextRetries++;
        log("  context limit - retrying with a FRESH session (agent recovers state from disk)");
        delete sessions[key];
        prompt = continuationPrompt(config, "the previous session hit the model's context limit; all durable state must come from git and the workspace files") + "\n\nStart a fresh line of work in this new session. First re-establish state from disk (git status/log, spec, report files), then finish the remaining task.";
        continue;
      }
      await halt(`Context limit hit twice during ${agent}/${feature.id}.`, "context");
      return { ok: false, fatal: true };
    }
    if (cls === "timeout" || cls === "inactivity") {
      if (resumeCount < 2) {
        resumeCount++;
        log(`  ${cls} — resuming same session with a continuation prompt`);
        await sleepInterruptible(30_000);
        prompt = continuationPrompt(config, cls);
        continue;
      }
      await halt(`Repeated ${cls} timeouts during ${agent}/${feature.id}.`, cls);
      return { ok: false, fatal: true };
    }
    if (cls === "rate_limit") {
      backoffLevel += 1;
      const wait = backoffMs(config, "rate_limit", backoffLevel);
      log(`  rate limited — backing off ${Math.round(wait / 1000)}s (level ${backoffLevel})`);
      await sleepInterruptible(wait);
      prompt = continuationPrompt(config, "provider rate limit");
      continue;
    }
    // network | silent_failure | unknown
    errorsSeen++;
    if (errorsSeen > (config.backoff?.errorMaxRetries ?? 2)) {
      await halt(`Repeated ${cls} errors during ${agent}/${feature.id} — giving up after ${errorsSeen} attempts.`, cls);
      return { ok: false, fatal: true };
    }
    await sleepInterruptible(backoffMs(config, cls, 1));
    prompt = continuationPrompt(config, cls);
  }
}

async function halt(reason, kind) {
  const s = loadState();
  s.halted = { reason, kind, at: new Date().toISOString() };
  saveState(s);
  log(`HALT (${kind}): ${reason}`);
  log("Pipeline halted for human review. Resume later with: node scripts/run.mjs --resume");
  try {
    writeMorningReview(s, `HALTED (${kind}) — ${reason}`);
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------- verdict files

export const TEST_VERDICT_SHAPE = `{ "verdict": "PASS" | "FAIL", "summary": "...", "requiredFixes": ["..."], "humanReviewNeeded": true|false }`;
export const PM_VERDICT_SHAPE = `{ "decision": "APPROVE"|"REJECT"|"ESCALATE", "rationale": "...", "requiredChanges": ["..."], "nextStageOk": true|false, "humanReviewNeeded": true|false, "notes": "..." }`;

// F-027 (PROP-11): extraction bounds. A verdict JSON is small; the caps keep a
// pathological final message (thousands of braces) from turning the scan into
// an unbounded parse loop. Spans larger than MAX_EXTRACT_SPAN_CHARS are never
// a verdict; after MAX_EXTRACT_ATTEMPTS parse attempts the message is treated
// as having no extractable verdict (the nudge path runs, as before).
const MAX_EXTRACT_SPAN_CHARS = 8192;
const MAX_EXTRACT_ATTEMPTS = 500;
const VERDICT_FIELDS = {
  test: {
    keys: ["verdict", "summary", "requiredFixes", "humanReviewNeeded"],
    enums: { verdict: ["PASS", "FAIL"] },
    booleans: ["humanReviewNeeded"],
    strings: ["summary"],
    stringArrays: ["requiredFixes"],
  },
  pm: {
    keys: ["decision", "rationale", "requiredChanges", "nextStageOk", "humanReviewNeeded", "notes"],
    enums: { decision: ["APPROVE", "REJECT", "ESCALATE"] },
    booleans: ["nextStageOk", "humanReviewNeeded"],
    strings: ["rationale", "notes"],
    stringArrays: ["requiredChanges"],
  },
};

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Every balanced {...} span in `text` (string-aware, innermost first). */
function jsonSpans(text) {
  const spans = [];
  const stack = [];
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") stack.push(i);
    else if (ch === "}" && stack.length) spans.push(text.slice(stack.pop(), i + 1));
  }
  return spans;
}

/**
 * Extract + strictly validate a verdict object from an agent's final assistant
 * message (F-027, PROP-11). Candidates are balanced {...} spans (code fences
 * are just surrounding prose to the scanner); the FIRST candidate that
 * strictly matches the kind's shape constant wins. "Strictly" means exactly
 * the shape's keys with exact types/enum values — a malformed extract is
 * discarded (returns null) so the proven nudge path runs. This is a retrieval
 * optimization, never a second chance to approve a malformed verdict.
 */
export function extractVerdict(message, kind) {
  const spec = VERDICT_FIELDS[kind];
  if (!spec || typeof message !== "string" || !message.includes("{")) return null;
  let attempts = 0;
  for (const span of jsonSpans(message)) {
    if (span.length > MAX_EXTRACT_SPAN_CHARS) continue;
    if (++attempts > MAX_EXTRACT_ATTEMPTS) return null;
    let parsed;
    try {
      parsed = JSON.parse(span);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const keys = Object.keys(parsed);
    if (keys.length !== spec.keys.length || !spec.keys.every((k) => keys.includes(k))) continue;
    if (Object.entries(spec.enums).some(([k, allowed]) => !allowed.includes(parsed[k]))) continue;
    if (spec.booleans.some((k) => typeof parsed[k] !== "boolean")) continue;
    if (spec.strings.some((k) => typeof parsed[k] !== "string")) continue;
    if (spec.stringArrays.some((k) => !isStringArray(parsed[k]))) continue;
    return parsed;
  }
  return null;
}

/**
 * F-044 (PROP-22): which session a verdict nudge runs in. Continue the phase
 * session when possible — it already holds everything the re-ask needs, and a
 * fresh-session nudge re-pays nearly the whole phase cost (measured over the
 * last 50 tokenLog turns: nudges consumed 11,457,427 input = 16.0% of the
 * team total; every pm-nudge cost more than its pm turn). Returns null — the
 * pre-F-044 fresh-session nudge — when the F-032 within-session input breaker
 * fired for that session (a retired session never absorbs another turn) or
 * when no phase session id is known. Pure and exported so the
 * in-session-vs-fresh selection is testable in isolation.
 */
export function nudgeSessionId(sessionId, breakerFired) {
  if (breakerFired) return null;
  return sessionId ?? null;
}

/**
 * F-044 (PROP-22): whether the F-032 input breaker applies to this session
 * right now — cumulative input over the role threshold means the breaker
 * fired for it (it was retired, or survived only via the one allowed
 * continuation). Injectable `context.breakerReading` follows the getVerdict
 * injection pattern so tests drive this without the real token API.
 */
function breakerFiredForSession(agent, sessionId, context = {}) {
  if (!sessionId) return false;
  const reading = (context.breakerReading ?? breakerReading)(agent, sessionId, context);
  return Boolean(reading && reading.input > reading.limit);
}

/**
 * F-044 (PROP-22): append one verdictMiss record to state.json so a missing
 * verdict file becomes analyzable data instead of anecdote. Bounded like
 * tokenLog (last 100 kept). Fields: agent, feature, whether the final
 * message contained the kind's end marker (PM_VERDICT_WRITTEN /
 * TEST_REPORT_WRITTEN), whether F-027's auto-extract was attempted — plus
 * `at`, like every other state record. Injectable state I/O follows the
 * getVerdict/breakerReading injection pattern.
 */
export function recordVerdictMiss(agent, featureId, flags, context = {}) {
  const logFn = context.log ?? log;
  const record = {
    at: new Date().toISOString(),
    agent,
    feature: featureId,
    endMarkerInFinalMessage: Boolean(flags?.endMarkerInFinalMessage),
    extractAttempted: Boolean(flags?.extractAttempted),
  };
  try {
    const s = (context.loadState ?? loadState)();
    s.verdictMiss = [...(s.verdictMiss ?? []).slice(-99), record];
    (context.saveState ?? saveState)(s);
  } catch (err) {
    logFn(`  verdictMiss: failed to record: ${err?.message ?? err}`);
  }
  logFn(
    `  verdictMiss (${record.agent}/${record.feature}): endMarker=${record.endMarkerInFinalMessage} extractAttempted=${record.extractAttempted}`,
  );
  return record;
}

/**
 * F-057 (PROP-36): the per-verdict turn cap. N=4 — the window's non-storm
 * maximum is 2 turns per feature (the PROP-36 control group); 4 gives 2×
 * headroom before a multi-turn ratification reads as a loop.
 */
export const VERDICT_LOOP_PARK_TURNS = 4;

/**
 * F-057 (PROP-36): count the trailing consecutive same-phase turns for one
 * feature's verdict flow in tokenLog (agent/feature/phase are already
 * recorded per turn, so the pressure is readable without new state). The
 * phase family is the verdict kind plus its nudges ("pm" + "pm-nudge") —
 * the F-045 ratification loop alternated both, so only the family counts
 * pressure. Pure scan: a landed verdict always produces a turn of another
 * phase (rework build/test turns, planning) or ends the flow, so the broken
 * run IS the reset — no tracked state to clear.
 */
export function consecutiveVerdictTurns(tokenLog, featureId, kind) {
  const family = [kind, `${kind}-nudge`];
  let count = 0;
  for (let i = (tokenLog ?? []).length - 1; i >= 0; i--) {
    const t = tokenLog[i];
    if (t?.feature !== featureId || !family.includes(t?.phase)) break;
    count++;
  }
  return count;
}

/**
 * F-057 (PROP-36): park a verdict flow that hit the turn cap (N=4
 * consecutive same-phase turns without a landed verdict) instead of
 * re-nudging. Uses the existing parked-incident machinery — state.halted
 * with parkedUntil, the exact fields the quota park and the failure
 * ladder's park write — so the pipeline goes quiet until the park expires,
 * then lets exactly one attempt through; if the verdict is still missing,
 * the cap re-parks. The feature itself is untouched (loss-free parking):
 * its status and files wait with the draft in hand. Injectable state I/O
 * follows the getVerdict injection pattern.
 */
function parkVerdictLoop(agent, feature, kind, turns, context = {}) {
  const cfg = context.config ?? config;
  const logFn = context.log ?? log;
  const id = feature.id ?? feature;
  const draftPath = join(cfg.workspace, "features", id, "verdict-draft.md");
  const reason = `${agent} ran ${turns} consecutive ${kind} turns for ${id} without a landed verdict — parked instead of re-nudging (F-057, PROP-36).`;
  try {
    const s = (context.loadState ?? loadState)();
    s.halted = {
      reason,
      kind: "verdict-loop",
      at: new Date().toISOString(),
      parkedUntil: new Date(Date.now() + (cfg.verdictLoopParkMs ?? 60 * 60_000)).toISOString(),
    };
    (context.saveState ?? saveState)(s);
  } catch (err) {
    logFn(`  verdict-loop park: failed to record: ${err?.message ?? err}`);
  }
  (context.writeReviewNote ?? writeReviewNote)(
    "verdict-loop",
    `${agent}/${id} parked — ${turns} consecutive ${kind} turns without a verdict`,
    `${reason}\n\nThe pipeline is parked (state.halted.parkedUntil) and lets one attempt through per park expiry; the feature waits with its files intact (loss-free). Partial dispositions live in ${draftPath} — scratch only, never read by the orchestrator. To clear it: write the verdict file, or resume with node scripts/run.mjs --resume.`,
  );
  logFn(`  verdict loop (${agent}/${id}): ${turns} consecutive ${kind} turns without a verdict — parked (F-057, PROP-36)`);
}

/**
 * A verdict file only counts when it carries the decision field its agent was
 * told to write. Shape is checked separately from the decision value so a
 * malformed file (e.g. the tester-shaped pm-verdict.json F-075 looped on for
 * 173 retries, 2026-12-11) is treated as "rewrite it", never as a REJECT.
 */
function testVerdictOk(verdict) {
  return Boolean(verdict) && (verdict.verdict === "PASS" || verdict.verdict === "FAIL");
}

function pmVerdictOk(verdict) {
  return Boolean(verdict) && (verdict.decision === "APPROVE" || verdict.decision === "REJECT" || verdict.decision === "ESCALATE");
}

/** Fetch the agent's verdict file, extracting it from the final message first. */
export async function getVerdict(agent, feature, kind, finalMessage, context = {}) {
  const cfg = context.config ?? config;
  const logFn = context.log ?? log;
  const turnFn = context.turn ?? turn;
  const read = context.readJsonIfExists ?? readJsonIfExists;
  const dir = join(cfg.workspace, "features", feature.id);
  const file = join(dir, kind === "test" ? "test-verdict.json" : "pm-verdict.json");
  const shape = kind === "test" ? TEST_VERDICT_SHAPE : PM_VERDICT_SHAPE;

  let verdict = read(file);
  let extractAttempted = false; // F-044: was F-027's auto-extract attempted for this miss?
  if (!verdict && finalMessage) {
    extractAttempted = true;
    // F-027 (PROP-11): when the agent finishes without writing the file, the
    // verdict JSON is usually already in the finished turn's final message —
    // extract it here instead of spending a full nudge turn re-asking for it
    // (measured ~1.77M input tokens re-spent across ~14-16 nudge events in one
    // batch). Strict validation only: on any failure the nudge below runs
    // exactly as before.
    const extracted = extractVerdict(finalMessage, kind);
    if (extracted) {
      writeJsonAtomic(file, extracted);
      logFn("  verdict extracted from final message (nudge saved)");
      verdict = extracted;
    }
  }
  if (!verdict) {
    logFn(`  verdict file missing - nudging ${agent}`);
    // F-044 (PROP-22): instrument the miss — one bounded state.json record
    // per missing verdict file, so the repeated miss pattern (10/10 pm-nudge
    // pairs in the last 50 tokenLog turns) becomes root-causeable data.
    // Analysis of the signal is NEXT cycle's work, not this feature's.
    recordVerdictMiss(
      agent,
      feature.id ?? feature,
      {
        endMarkerInFinalMessage:
          typeof finalMessage === "string" &&
          finalMessage.includes(kind === "test" ? "TEST_REPORT_WRITTEN" : "PM_VERDICT_WRITTEN"),
        extractAttempted,
      },
      context,
    );
    // F-057 (PROP-36): the per-verdict turn cap. tokenLog already records
    // agent/feature/phase per turn, so the consecutive same-phase pressure
    // is readable without new state. At N=4 turns without a landed verdict
    // the flow shows the F-045 loop signature (flat output, declining
    // reasoning — a loop, not progress): park instead of re-nudging.
    // runFeature's verdict-missing halt below keeps this park (no clobber).
    const prior = consecutiveVerdictTurns(
      (context.loadState ?? loadState)().tokenLog,
      feature.id ?? feature,
      kind,
    );
    if (prior >= VERDICT_LOOP_PARK_TURNS) {
      parkVerdictLoop(agent, feature, kind, prior, context);
      return null;
    }
    // The nudge about to run is turn (prior + 1) of this verdict flow; from
    // the 2nd turn of a multi-turn ratification on it carries the draft-file
    // instruction (F-057, PROP-36).
    const flowTurn = prior + 1;
    // F-044 (PROP-22): the nudge CONTINUES the phase session — it already
    // holds everything the re-ask needs, and a fresh-session nudge re-pays
    // nearly the whole phase cost (the planner-nudge pattern, plannerPass).
    // The F-032 breaker stays effective: a session the breaker fired for
    // (cumulative input over the role threshold) falls back to the
    // fresh-session nudge instead of absorbing another turn.
    const nudgeSession = nudgeSessionId(
      context.sessionId ?? null,
      breakerFiredForSession(agent, context.sessionId ?? null, context),
    );
    if (nudgeSession) logFn(`  nudge continues session ${nudgeSession} (in-session, PROP-22)`);
    await turnFn(agent, feature, nudgeVerdict(cfg, feature, kind, file, shape, flowTurn), nudgeSession, `${kind}-nudge`);
    verdict = read(file);
  }
  if (!verdict) return null;
  return verdict;
}

// ---------------------------------------------------------------- lifecycle

let queue = null;

function newFeatureId(q) {
  const nums = q.features.map((f) => Number(f.id.replace(/^F-/, ""))).filter((n) => Number.isFinite(n));
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  return `F-${String(next).padStart(3, "0")}`;
}

/** Ensure every non-planned feature has a spec. Returns false if planner failed. */
async function ensureSpec(feature) {
  const specPath = join(featureDir(feature), "spec.md");
  if (existsSync(specPath)) return true;
  mkdirSync(featureDir(feature), { recursive: true });
  if (feature.kind === "verify") {
    // Verification specs are mechanical — the orchestrator writes them.
    writeFileSync(
      specPath,
      `# ${feature.id}: ${feature.title}\n\nIndependently verify milestone ${feature.milestone} against AGENTS.md (Current state) and the design doc docs/superpowers/specs/2026-11-29-groundwork-design.md (its §8 table is the milestone/build plan).\n\n## Acceptance criteria\n\n1. All gates pass in the worktree: lint, typecheck, unit tests, secret-scan, smoke (record exact counts).\n2. Every exit criterion of the milestone listed in the design doc's §8 milestone table is re-verified with evidence (not taken from the status records).\n3. E2E harness scenarios relevant to this milestone pass; extend the harness with at least one scenario covering this milestone's UI.\n4. The milestone's manual testing guide (docs/testing/<milestone>.md) exists and matches reality; update it where it drifted.\n5. Findings reported honestly: blockers, majors, minors, notes — with reproduction evidence.\n\n## Out of scope\n\nNo new features; fixes only where a verification finding is small and safe (follow-up commits on the feature branch).`,
      "utf8",
    );
    return true;
  }
  const result = await turn("planner", feature, plannerPrompt(config, plannerContext()), null, "spec");
  return result.ok && existsSync(specPath);
}

function plannerContext() {
  const s = loadState();
  const done = queue.features.filter((f) => f.status === "done");
  const rejected = queue.features.filter((f) => f.status === "rejected");
  const recent = done.slice(-5).map((f) => `${f.id} ${f.title} — approved & merged`);
  const rejectedList = rejected.slice(-5).map((f) => `${f.id} ${f.title} — skipped (rework budget exhausted; see review-notes/rework-exhausted)`);
  return [
    `Features completed so far: ${s.featuresDone}`,
    recent.length ? `Recently approved:\n- ${recent.join("\n- ")}` : "No features completed yet.",
    rejectedList.length ? `Recently skipped (may need re-planning under a new feature id if the milestone requires the work):\n- ${rejectedList.join("\n- ")}` : "",
    `Stage-transition history: see pm-verdict.json files under ${config.workspace}\\features\\ (nextStageOk flags). The next unstarted milestone must not be queued unless the predecessor's PM set nextStageOk=true.`,
    `Current queue: ${queue.features.length} features, ${queue.features.filter((f) => f.status === "planned").length} still planned.`,
  ].filter(Boolean).join("\n");
}

async function plannerPass(state) {
  // Parked after a legitimate "nothing queueable" (QUEUE_BLOCKED) — cheap
  // no-op cycles until the park expires, instead of burning a planning turn.
  if (state.plannerBlockedUntil && Date.parse(state.plannerBlockedUntil) > Date.now()) {
    return false;
  }
  queue = loadQueue();
  const pending = queue.features.filter((f) => !["done", "rejected"].includes(f.status));
  if (pending.length > 0) {
    state.plannerBlockedUntil = null;
    saveStateMerged(state, ["plannerBlockedUntil"]);
    return true;
  }
  log("Queue empty — running planner…");
  const result = await turn("planner", { id: "PLANNER", title: "queue planning", sessions: {} }, plannerPrompt(config, plannerContext()), null, "plan");
  const persistPlannerSession = (sid) => {
    if (sid) {
      state.plannerSession = sid;
      saveStateMerged(state, ["plannerSession"]);
    }
  };
  persistPlannerSession(result.sessionId);
  if (!result.ok) return false;
  queue = loadQueue();
  if (!queue.features.some((f) => !["done", "rejected"].includes(f.status))) {
    // The turn ended without a queue. Before anything expensive: one cheap
    // in-session nudge — the session already holds everything it explored.
    log("  planner ended without a queue — in-session continuation nudge…");
    const nudge = await turn("planner", { id: "PLANNER", title: "queue planning", sessions: {} }, plannerQueueNudgePrompt(config), result.sessionId, "plan-nudge");
    persistPlannerSession(nudge.sessionId ?? result.sessionId);
    queue = loadQueue();
    if (queue.features.some((f) => !["done", "rejected"].includes(f.status))) {
      state.plannerBlockedUntil = null;
      saveStateMerged(state, ["plannerBlockedUntil"]);
      return true;
    }
    const blockedText = /QUEUE_BLOCKED/i.test(result.text ?? "") || /QUEUE_BLOCKED/i.test(nudge.text ?? "");
    if (blockedText) {
      // The planner explicitly reports everything is gated — a legitimate
      // "nothing to do", not a failure. Note it once and park (default 60 min).
      const parkMs = config.plannerBlockedParkMs ?? 60 * 60_000;
      state.plannerBlockedUntil = new Date(Date.now() + parkMs).toISOString();
      saveStateMerged(state, ["plannerBlockedUntil"]);
      writeReviewNote(
        "planner-blocked",
        "Planner reports nothing queueable right now",
        `${result.text?.slice(-1500) ?? "(no detail)"}\n\nParking the planner until ${state.plannerBlockedUntil} — no agent turns will run (no token burn). The pipeline self-resumes after that; nothing for the human to do unless the note shows a wrong gate decision.`,
      );
      log(`Planner: nothing queueable (QUEUE_BLOCKED) — parking until ${state.plannerBlockedUntil}.`);
      return false;
    }
    return false; // no marker → treated as a planner failure by the caller
  }
  state.plannerBlockedUntil = null;
  saveStateMerged(state, ["plannerBlockedUntil"]);
  return true;
}

/**
 * Standing policy (design doc §8: the team never stalls waiting on human
 * setup steps; §7.13: Joseph reviews async each morning): NOTHING may block
 * the pipeline waiting for Joseph's review. When a feature exhausts its
 * rework budget, the old
 * behavior halted the whole pipeline for a human — instead the feature is
 * skipped (status "rejected" with a full incident note) and the pipeline
 * moves on; the planner can re-plan the milestone's remaining work later,
 * and Joseph reviews the note ASYNC. Genuine hard stops (dead API key,
 * spend outside free tiers, user-data destruction, security, legal) still
 * halt — those cannot be delegated.
 */
function exhaustRework(feature, detail) {
  feature.status = "rejected";
  feature.rejectedAt = new Date().toISOString();
  saveQueue(queue);
  writeReviewNote(
    "rework-exhausted",
    `${feature.id} skipped — rework budget exhausted (pipeline continues)`,
    `${detail}\n\nAction: the feature is marked rejected and the pipeline moves on to the next feature — nothing waits for Joseph (standing policy, design doc §8/§7.13). The planner may re-plan this work under a new feature id if the milestone requires it; Joseph reviews this note ASYNC.`,
  );
  log(`  ${feature.id}: rework budget exhausted — SKIPPED (rejected; note written; pipeline continues)`);
  return true;
}

async function runFeature(state, feature) {
  const dir = featureDir(feature);
  mkdirSync(dir, { recursive: true });
  log(`Feature ${feature.id}: ${feature.title} [${feature.status}]`);

  // Halted on a PM escalation — a recorded human approval un-halts it at the
  // PM-verdict step (no PM re-run; the verdict is already on file).
  if (feature.status === "halted" && existsSync(join(dir, "human-approval.json"))) {
    log(`  human approval on file — resuming ${feature.id} at PM verdict handling`);
    feature.status = "pm";
    saveQueue(queue);
  }

  // Halted on a human rejection — back to building with the rejection as the
  // rework brief (consumed by the build loop below).
  if (feature.status === "halted" && existsSync(join(dir, "human-rejection.json"))) {
    log(`  human rejection on file — ${feature.id} returns to building`);
    feature.reworks = (feature.reworks ?? 0) + 1;
    feature.status = "building";
    saveQueue(queue);
  }

  // SPEC
  if (feature.status === "planned") {
    if (!(await ensureSpec(feature))) {
      await halt(`Planner could not produce spec for ${feature.id}.`, "planner");
      return false;
    }
    feature.status = feature.kind === "verify" ? "testing" : "building";
    saveQueue(queue);
  }

  // BUILD loop (skipped for pure-verify features until the tester demands fixes)
  const buildNeeded = () => feature.status === "building";
  while (buildNeeded()) {
    const rejectionFile = join(dir, "human-rejection.json");
    const rejection = readJsonIfExists(rejectionFile);
    const briefFile = join(dir, "rework-brief.json");
    const brief = readJsonIfExists(briefFile);
    let prompt;
    if (rejection?.reason) {
      rmSync(rejectionFile, { force: true }); // one-shot brief
      prompt = builderReworkPrompt(config, feature, String(rejection.reason), "the human's rejection");
    } else if (brief?.reason) {
      // One-shot brief from mechanical verification (E2E pre-merge). Consumed
      // exactly once; a later rework falls back to tester/PM feedback.
      rmSync(briefFile, { force: true });
      prompt = builderReworkPrompt(config, feature, String(brief.reason), brief.source ?? "mechanical verification");
    } else {
      const priorReport = readFileIfExists(join(dir, "test-verdict.json"));
      const feedback = priorReport ? readFileIfExists(join(dir, "test-report.md")) ?? "" : "";
      prompt =
        feature.reworks > 0 && feedback
          ? builderReworkPrompt(config, feature, feedback, "tester/PM feedback")
          : builderPrompt(config, feature, "");
    }
    // Any rework starts a FRESH builder session. The accumulated session is
    // the single biggest token cost in the pipeline: every model call inside
    // a turn re-sends the whole conversation (quadratic growth — measured
    // live: 4.86M input tokens average per builder turn, 14.6M over three
    // turns), and a rework re-bills ALL of it to make a targeted fix. The
    // distilled handoff (rework brief + reports on disk) replaces the
    // transcript. Mid-turn retries still resume the SAME session — only
    // deliberate reworks reset here.
    if (feature.reworks > 0 && feature.sessions?.builderSession) {
      log(`  rework: fresh builder session (prior ${feature.sessions.builderSession} retired — context cost)`);
      delete feature.sessions.builderSession;
      saveQueue(queue);
    }
    const result = await turn("builder", feature, prompt, null, "build");
    if (!result.ok) return false;
    feature.status = "testing";
    saveQueue(queue);
    break;
  }

  // TEST loop
  while (feature.status === "testing") {
    const isRerun = feature.reworks > 0 && readFileIfExists(join(dir, "build-report.md"));
    const prompt = testerPrompt(config, feature, isRerun ? "\n# RE-TEST context\nThe builder has made follow-up commits since your last review. Re-verify." : "");
    const result = await turn("tester", feature, prompt, null, "test");
    if (!result.ok) return false;

    const verdict = await getVerdict("tester", feature, "test", result.text, { sessionId: result.sessionId });
    if (!verdict) {
      // F-057 (PROP-36): when the turn cap parked the flow (verdict-loop),
      // keep that park — a fresh halt here would clobber parkedUntil and
      // re-enter the retry ladder the cap just replaced.
      if (!loadState().halted) await halt(`Tester never wrote test-verdict.json for ${feature.id}.`, "verdict-missing");
      return false;
    }

    if (!testVerdictOk(verdict)) {
      feature.invalidVerdictCount = (feature.invalidVerdictCount ?? 0) + 1;
      // Same pathology as F-075's PM loop: a malformed verdict cannot be
      // fixed by re-prompting a session that never produced a valid one.
      // Retire it so the retry starts from a bounded context.
      if (feature.sessions?.testerSession) {
        delete feature.sessions.testerSession;
      }
      saveQueue(queue);
      if (feature.invalidVerdictCount >= (config.maxInvalidVerdicts ?? 3)) {
        return exhaustRework(
          feature,
          `Tester wrote a malformed test-verdict.json ${feature.invalidVerdictCount} times (last verdict=${JSON.stringify(verdict.verdict)}; expected PASS/FAIL).`,
        );
      }
      await halt(`Tester wrote an invalid verdict ("${verdict.verdict}") for ${feature.id}.`, "verdict-invalid");
      return false;
    }
    feature.invalidVerdictCount = 0;

    if (verdict.verdict === "PASS") {
      feature.status = "pm";
      saveQueue(queue);
      break;
    }
    feature.reworks = (feature.reworks ?? 0) + 1;
    if (feature.reworks > config.maxReworks) {
      return exhaustRework(
        feature,
        `Tester FAIL verdict could not be resolved within ${config.maxReworks} rework cycles. Latest fixes required: ${(verdict.requiredFixes ?? []).join("; ")}`,
      );
    }
    log(`  tester FAIL → builder rework #${feature.reworks}`);
    feature.status = "building";
    saveQueue(queue);
  }

  // PM review
  if (feature.status === "pm") {
    const humanApproval = readJsonIfExists(join(dir, "human-approval.json"));
    let verdict = readJsonIfExists(join(dir, "pm-verdict.json"));
    const mergeRetryFile = join(dir, "merge-retry.json");
    const mergeRetry = readJsonIfExists(mergeRetryFile);
    const branchHead = gitCmd(config.tree, ["rev-parse", "--verify", `devteam/${feature.id}`]);
    const headSha = branchHead.ok ? branchHead.out.trim() : "";
    // A prior merge attempt failed while this exact branch head was already
    // PM-approved. Re-running PM + gates + E2E against unchanged code is pure
    // token burn (seen live: 8 identical PM cycles on F-045). Retry only the
    // mechanical merge. A changed branch head invalidates the record, so real
    // rework still goes through PM review.
    const retryingMerge =
      Boolean(verdict) &&
      verdict.decision === "APPROVE" &&
      verdict.humanReviewNeeded !== true &&
      Boolean(mergeRetry?.branchHead) &&
      mergeRetry.branchHead === headSha;
    if (retryingMerge) {
      log(`  PM APPROVE already on file for ${headSha.slice(0, 12)} — retrying the merge directly (no PM/gates/E2E re-run).`);
    } else if (verdict && humanApproval && pmVerdictOk(verdict)) {
      log("  PM verdict already on file; human approval recorded — skipping PM re-run.");
    } else {
      // A malformed verdict can never be approved, and re-firing the same PM
      // session cannot fix it: the F-075 incident (2026-12-11) re-ran a 3.3M
      // input-token PM session 173 times while the file never changed. Retire
      // the session so the full review runs again with a fresh context.
      if (verdict && !pmVerdictOk(verdict)) {
        log(
          `  pm-verdict.json has an invalid shape (decision=${JSON.stringify(verdict.decision)}) - retiring the PM session and re-reviewing in a fresh one.`,
        );
        if (feature.sessions?.pmSession) {
          delete feature.sessions.pmSession;
          saveQueue(queue);
        }
      }
      const result = await turn("pm", feature, pmPrompt(config, feature), null, "pm");
      if (!result.ok) return false;
      verdict = await getVerdict("pm", feature, "pm", result.text, { sessionId: result.sessionId });
    }
    if (!verdict) {
      // F-057 (PROP-36): keep a verdict-loop park from getVerdict (see the
      // tester branch above) — do not clobber it with a fresh halt.
      if (!loadState().halted) await halt(`PM never wrote pm-verdict.json for ${feature.id}.`, "verdict-missing");
      return false;
    }

    if (verdict.decision === "REJECT") {
      feature.reworks = (feature.reworks ?? 0) + 1;
      if (feature.reworks > config.maxReworks) {
        return exhaustRework(feature, `PM rejected ${feature.id} and the rework budget is exhausted. Rationale: ${verdict.rationale}`);
      }
      log(`  PM REJECT → builder rework #${feature.reworks}`);
      rmSync(mergeRetryFile, { force: true }); // stale approval no longer matches the rework
      feature.status = "building";
      saveQueue(queue);
      return true; // continue processing this feature on the next pass
    }

    if (verdict.decision === "ESCALATE" || verdict.humanReviewNeeded === true) {
      if (humanApproval) {
        // The human has reviewed and approved the escalation — consume the
        // approval (one-shot) and treat the verdict as an approval.
        rmSync(join(dir, "human-approval.json"), { force: true });
        verdict = { ...verdict, decision: "APPROVE" };
        log(`  human approval (at ${humanApproval.at}) overrides the escalation for ${feature.id} — proceeding.`);
      } else {
        feature.status = "halted";
        saveQueue(queue);
        await halt(
          `PM escalated/flagged ${feature.id} for human review: ${verdict.rationale}`,
          "pm-escalate",
        );
        return false;
      }
    }

    if (!pmVerdictOk(verdict)) {
      feature.invalidVerdictCount = (feature.invalidVerdictCount ?? 0) + 1;
      saveQueue(queue);
      if (feature.invalidVerdictCount >= (config.maxInvalidVerdicts ?? 3)) {
        return exhaustRework(
          feature,
          `PM wrote a malformed pm-verdict.json ${feature.invalidVerdictCount} times (last decision=${JSON.stringify(verdict.decision)}; expected APPROVE/REJECT/ESCALATE).`,
        );
      }
      await halt(`PM wrote invalid decision "${verdict.decision}" for ${feature.id}.`, "verdict-invalid");
      return false;
    }
    feature.invalidVerdictCount = 0;
    saveQueue(queue);

    // APPROVE → orchestrator re-verifies gates mechanically, then merges.
    log("  PM APPROVE — orchestrator re-verifying gates before merge…");
    if (!retryingMerge && config.verifyGatesOnApprove) {
      const gates = runGates(config.tree, "full");
      const summary = gatesSummary(gates);
      log(`  gate re-verification: ${summary.map((g) => `${g.name}=${g.ok ? "ok" : "FAIL"}`).join(", ")}`);
      if (!allGatesOk(gates)) {
        feature.reworks = (feature.reworks ?? 0) + 1;
        feature.status = "building";
        saveQueue(queue);
        writeFileSync(join(dir, "orchestrator-gate-failure.txt"), JSON.stringify(summary, null, 2), "utf8");
        await halt(`Gates failed during mechanical re-verification for ${feature.id} — the tester's PASS did not hold. Human should inspect.`, "gates-regressed");
        return false;
      }
    }
    if (!retryingMerge && config.e2eOnApprove && config.e2e?.enabled) {
      log("  running E2E suite before merge…");
      let e2e = await runE2eSuite();
      if (!e2e.ok) {
        // One retry distinguishes a flaky/timing-sensitive scenario from a
        // real regression before paying for a builder rework cycle. The E2E
        // suite costs ~60-120 s and zero LLM tokens; a false rework costs a
        // full builder+tester+PM cycle. The tester's F-005 run passed what
        // the orchestrator's run failed on the same code — timing flake.
        log("  E2E failed — re-running once to rule out a timing flake…");
        const retry = await runE2eSuite();
        if (retry.ok) {
          log("  E2E retry PASSED — first failure was a flake; proceeding to merge (recorded in the log, not the queue).");
          e2e = retry;
        } else {
          e2e = retry;
        }
      }
      if (!e2e.ok) {
        // E2E is a functional test of the running app — a failure is the
        // BUILDER's to fix, not the PM's to re-approve. The old behavior
        // (halt → park → retry) re-entered at the PM stage, whose verdict
        // was already on file, so every cycle re-approved the same build and
        // failed the same E2E — 9 streak cycles overnight on F-005 before
        // this was fixed (2026-11-07). Route the failure back to the builder
        // as a one-shot rework brief instead.
        const failed = (e2e.report?.scenarios ?? [])
          .flatMap((s) =>
            (s.checks ?? [])
              .filter((c) => !c.ok)
              .map((c) => `- [${s.name}] ${c.name}${c.detail ? ` — ${String(c.detail).split("\n")[0]}` : ""}`),
          )
          .join("\n");
        const reason = `The orchestrator's post-approval E2E suite failed (functional black-box test of the running app). Failing checks:\n${failed || "(no detail captured — see the report)"}\n\nFull report: ${e2e.reportPath} (failure screenshots at the paths inside).\n\nFix the application so these checks pass. Do NOT weaken, skip, or edit the E2E scenario to make it pass — if you believe a check is wrong, say so explicitly in your build report instead. The UI must actually render what the checks wait for.`;
        writeJsonAtomic(join(dir, "rework-brief.json"), {
          reason,
          source: "E2E pre-merge verification",
          reportPath: e2e.reportPath,
          at: new Date().toISOString(),
        });
        feature.reworks = (feature.reworks ?? 0) + 1;
        if (feature.reworks > config.maxReworks) {
          return exhaustRework(
            feature,
            `Post-approval E2E failures could not be resolved within ${config.maxReworks} rework cycles. Failing: ${failed.slice(0, 400)}`,
          );
        }
        log(`  E2E FAIL → builder rework #${feature.reworks} (failing checks written to rework-brief.json)`);
        feature.status = "building";
        saveQueue(queue);
        return true; // next loop pass runs the builder with the brief
      }
    }

    const merge = mergeApprovedFeature(config, feature, log);
    if (!merge.ok) {
      // A merge conflict is the builder's to resolve: the feature branch must
      // absorb devteam/main. Route it back as a one-shot rework brief instead
      // of halting and re-running the PM against the same conflict.
      if (merge.code === "merge-conflict") {
        const reason = `The orchestrator could not merge devteam/${feature.id} into devteam/main (conflict aborted):\n\n${merge.error}\n\nMerge devteam/main into devteam/${feature.id}, resolve every conflict, keep the feature's behavior intact, run the gates, commit, and report what you resolved. Do not drop or weaken feature work to make the merge clean.`;
        writeJsonAtomic(join(dir, "rework-brief.json"), {
          reason,
          source: "merge conflict (mechanical merge)",
          at: new Date().toISOString(),
        });
        feature.reworks = (feature.reworks ?? 0) + 1;
        rmSync(mergeRetryFile, { force: true });
        if (feature.reworks > config.maxReworks) {
          return exhaustRework(feature, `Merge conflicts with devteam/main could not be resolved within ${config.maxReworks} rework cycles. Last conflict: ${String(merge.error).slice(0, 400)}`);
        }
        feature.status = "building";
        saveQueue(queue);
        log(`  merge conflict -> builder rework #${feature.reworks} (brief written)`);
        return true;
      }

      // Dirty-worktree / infrastructure failure: count attempts at this exact
      // branch head. After MAX_MERGE_ATTEMPTS, stop automatic retries and
      // hard-stop with the exact paths and remediation instead of looping.
      const headCheck = gitCmd(config.tree, ["rev-parse", "--verify", `devteam/${feature.id}`]);
      const headNow = headCheck.ok ? headCheck.out.trim() : headSha;
      const priorAttempts = mergeRetry && mergeRetry.branchHead === headNow ? mergeRetry.attempts ?? 0 : 0;
      const attempts = priorAttempts + 1;
      writeJsonAtomic(mergeRetryFile, {
        feature: feature.id,
        branchHead: headNow,
        attempts,
        code: merge.code ?? "merge-failed",
        dirty: merge.dirty ?? [],
        error: merge.error,
        at: new Date().toISOString(),
      });
      if (attempts >= MAX_MERGE_ATTEMPTS) {
        await halt(
          `Merge blocked for ${feature.id} after ${attempts} attempts at unchanged branch ${headNow.slice(0, 12)}:\n\n${merge.error}\n\nThe orchestrator stopped automatic retries because the same failure reproduced without the branch changing. Resolve the listed paths (commit, stash, or remove them) or fix the merge, then resume with: node scripts/run.mjs --resume`,
          "merge-blocked",
        );
        return false;
      }
      await halt(`Merge failed for ${feature.id} (attempt ${attempts}/${MAX_MERGE_ATTEMPTS}): ${merge.error}`, "merge-failed");
      return false;
    }
    rmSync(mergeRetryFile, { force: true });
    // Post-merge backup push (carried over from the source machinery) — the
    // work only reaching GitHub when the human remembers to promote it was
    // why origin sat 5 days stale. Best-effort; never blocks the pipeline.
    if (!merge.alreadyMerged && config.pushRemote !== false) {
      pushOriginMain(config, log);
    }

    // Deploy after the merge (design doc §7.13: auto-deploy on PM approval,
    // deploy from devteam/main). A failed deploy HALTs — the feature is
    // already merged, and deploy config/credentials are human territory.
    const deploy = runDeployStep(config, { log, feature });
    if (!deploy.ok) {
      await halt(
        `Deploy command failed after merging ${feature.id} (reason: ${deploy.reason}). The merge itself succeeded; fix the deploy configuration/credentials, then resume.`,
        "deploy-failed",
      );
      return false;
    }

    feature.status = "done";
    feature.approvedAt = new Date().toISOString();
    feature.nextStageOk = verdict.nextStageOk === true;
    saveQueue(queue);
    state.featuresDone++;
    state.featuresSinceOptimizer++;
    saveStateMerged(state);
    log(`  ✓ ${feature.id} APPROVED & MERGED into devteam/main`);
    return true;
  }

  return true;
}

async function runE2eSuite() {
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync("node", [join(config.devteam, "e2e", "run.mjs"), "--tree", config.tree], {
    encoding: "utf8",
    timeout: 3_600_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GV_E2E_TREE: config.tree, GV_E2E_STATE: config.state },
  });
  const reportPath = join(config.state, "e2e-latest.json");
  const report = readJsonIfExists(reportPath, null);
  return { ok: r.status === 0 && report?.ok === true, reportPath, report, output: `${r.stdout ?? ""}\n${r.stderr ?? ""}`.slice(-3000) };
}

/**
 * Post-merge deploy step (design doc §7.13: auto-deploy on PM approval — the
 * orchestrator deploys from devteam/main after the merge lands). Config-driven:
 * config.deploy = { enabled, command }. Disabled or absent deploy config logs
 * "deploy skipped (disabled)" and continues — never blocks the pipeline. When
 * enabled, the command runs via spawnSync with cmd /c (10-min timeout); a
 * non-zero exit (or timeout / spawn error) returns
 * { ok: false, reason: "deploy-failed" } so the caller HALTs for human review:
 * deployment credentials live outside the repo, and a deploy failure is not
 * something an agent turn can fix.
 */
export function runDeployStep(config, context = {}) {
  const log = context.log ?? (() => {});
  if (!config.deploy?.enabled) {
    log("deploy skipped (disabled)");
    return { ok: true, skipped: true, reason: "disabled" };
  }
  const command = String(config.deploy.command ?? "").trim();
  if (!command) {
    log("deploy is enabled but config.deploy.command is empty — failing for human review");
    return { ok: false, skipped: false, reason: "deploy-failed" };
  }
  log(`running deploy command: ${command}`);
  const r = spawnSync("cmd", ["/c", command], {
    cwd: config.tree,
    encoding: "utf8",
    timeout: 10 * 60_000,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) {
    log(`deploy command FAILED to run (${r.error.code ?? "error"}): ${r.error.message}`);
    return { ok: false, skipped: false, reason: "deploy-failed" };
  }
  if (r.status !== 0) {
    log(`deploy command FAILED (exit ${r.status}): ${`${r.stderr ?? ""}\n${r.stdout ?? ""}`.trim().slice(-500)}`);
    return { ok: false, skipped: false, reason: "deploy-failed" };
  }
  log("deploy command finished OK");
  return { ok: true, skipped: false, reason: null };
}

/** Compact per-agent + per-turn token table from state.tokenLog (last 50 turns). */
function tokenTable(state) {
  const log = state.tokenLog ?? [];
  if (log.length === 0) return "(no token measurements recorded yet)";
  const byAgent = {};
  for (const t of log) {
    const a = (byAgent[t.agent] ??= { input: 0, output: 0, turns: 0 });
    a.input += t.input ?? 0;
    a.output += t.output ?? 0;
    a.turns += 1;
  }
  const lines = ["Per agent (session-cumulative sums over recent turns):"];
  for (const [agent, a] of Object.entries(byAgent)) {
    lines.push(`- ${agent}: ${a.turns} turns, ${a.input} input tokens, ${a.output} output tokens`);
  }
  const heaviest = [...log].sort((x, y) => (y.input ?? 0) - (x.input ?? 0)).slice(0, 3);
  lines.push("Heaviest recent turns (input tokens):");
  for (const t of heaviest) {
    lines.push(`- ${t.at} ${t.agent}/${t.feature} ${t.phase}: ${t.input} in / ${t.output} out`);
  }
  return lines.join("\n");
}

async function optimizerPass(state) {
  const tokenBudget = config.optimizerTokenBudget ?? 20_000_000;
  const tokenTriggered = (state.tokensSinceOptimizer ?? 0) >= tokenBudget;
  if (state.featuresSinceOptimizer < (config.optimizerEveryN ?? 3) && !tokenTriggered) return;
  log(tokenTriggered
    ? `Running optimizer pass (token trigger: ${(state.tokensSinceOptimizer / 1e6).toFixed(1)}M since last pass)…`
    : "Running optimizer pass…");
  const result = await turn("optimizer", { id: "OPTIMIZER", title: "continuous improvement", sessions: {} }, optimizerPrompt(config, tokenTable(state)), null, "optimize");
  if (result.ok) {
    state.featuresSinceOptimizer = 0;
    state.tokensSinceOptimizer = 0;
    saveStateMerged(state, ["tokensSinceOptimizer", "featuresSinceOptimizer"]);
  }
}

// ---------------------------------------------------------------- modes

async function main() {
  // F-056 (PROP-42): startup self-attestation — every start records the
  // executing copy's byte length + sha256 against the merged repo copy in
  // state/orchestrator-startup.json. Warn-only best effort: a failure here
  // must never block the pipeline (deliverable 3).
  try {
    attestOrchestratorStart();
  } catch (err) {
    log(`startup self-attestation failed (best effort): ${err?.message ?? err}`);
  }
  if (MODE === "status") {
    const s = loadState();
    const q = loadQueue();
    console.log(JSON.stringify({ state: s, queue: q }, null, 2));
    return;
  }
  if (MODE === "reset") {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const archive = join(config.devteam, "archive", stamp);
    mkdirSync(archive, { recursive: true });
    if (existsSync(config.workspace)) cpSync(config.workspace, join(archive, "workspace"), { recursive: true });
    if (existsSync(config.state)) cpSync(config.state, join(archive, "state"), { recursive: true });
    rmSync(join(config.state, "lock.json"), { force: true });
    rmSync(statePath, { force: true });
    rmSync(queuePath, { force: true });
    log(`Archived old state to ${archive} and reset. Worktree branches kept.`);
    return;
  }

  // Keep-awake: from here on every mode is pipeline operation (loop, resume,
  // once, approve/reject resumption). Prevent system standby for the whole
  // run — a sleeping PC freezes the pipeline (seen live 2026-11-07: 5h25m).
  // status/reset/approve/reject-return paths above exit before this point.
  ensureKeepAwake(config, log);
  process.on("exit", () => stopKeepAwake(config));

  if (APPROVE_ID) {
    const q = loadQueue();
    const f = q.features.find((x) => x.id === APPROVE_ID);
    if (!f) {
      log(`--approve: no feature "${APPROVE_ID}" in the queue.`);
      return;
    }
    writeJsonAtomic(join(featureDir(f), "human-approval.json"), {
      approvedBy: "human",
      at: new Date().toISOString(),
    });
    log(`Human approval recorded for ${APPROVE_ID}. Resuming the pipeline…`);
    MODE = "resume";
  }

  if (REJECT_ID) {
    const q = loadQueue();
    const f = q.features.find((x) => x.id === REJECT_ID);
    if (!f) {
      log(`--reject: no feature "${REJECT_ID}" in the queue.`);
      return;
    }
    if (!REJECT_REASON) {
      log(`--reject: provide a reason: node scripts\\run.mjs --reject ${REJECT_ID} "what must change"`);
      return;
    }
    writeJsonAtomic(join(featureDir(f), "human-rejection.json"), {
      rejectedBy: "human",
      at: new Date().toISOString(),
      reason: REJECT_REASON,
    });
    log(`Human rejection recorded for ${REJECT_ID}. Resuming the pipeline (rework)…`);
    MODE = "resume";
  }

  const lock = acquireLock(config);
  if (!lock.ok) {
    log(`Another orchestrator is running (pid ${lock.holder.pid}). Exiting.`);
    return;
  }

  try {
    const state = loadState();

    if (MODE === "resume") {
      if (state.halted) {
        log(`Resuming from halt: ${state.halted.reason}`);
        state.halted = null;
        saveState(state);
      } else {
        log("No halt recorded — continuing the pipeline.");
      }
      // fall through into the normal loop below
    }

    if (state.halted && MODE === "loop") {
      const kind = state.halted.kind;
      const reason = state.halted.reason;

      // Parked incident: halted stays SET and carries parkedUntil, so every
      // future cycle gates here — quiet, cheap cycles (no agent turns, no
      // token burn) until the park expires. On expiry, exactly ONE attempt
      // is let through (halted cleared below); if the underlying issue
      // persists, the fresh halt re-parks (failStreak keeps counting), and
      // if the attempt succeeds, progress clears the streak entirely.
      if (state.halted.parkedUntil) {
        if (Date.parse(state.halted.parkedUntil) > Date.now()) {
          log(`Parked (${kind}) until ${state.halted.parkedUntil} — see workspace\\review-notes\\. Reason: ${reason}`);
          return;
        }
        log(`Park expired for (${kind}) — letting one attempt through. Reason: ${reason}`);
        state.halted = null;
        saveState(state);
        if (kind === "quota") {
          // A quota test turn costs nothing when the grant is still spent
          // (instant 402) and resumes the pipeline when it reset.
          log("Quota park expired — testing the provider with one turn…");
        }
      }

      // Genuine hard stops only: credentials a human must supply, or a PM
      // escalation the PM explicitly reserved for the human (hard-stop list,
      // human directive 2026-11-05).
      const hardStop = kind === "auth" || kind === "pm-escalate" || kind === "merge-blocked";
      if (hardStop) {
        log(`Halted (${kind}) — hard stop, waiting for the human. Reason: ${reason}`);
        return;
      }

      // Provider grant exhausted (fresh halt, not yet parked): park with a
      // single note; auto-resume needs no human input for resettable
      // free-tier grants. Guard: after a park expiry we cleared halted above
      // to let the attempt through — a null halted must not crash here
      // (seen live 2026-11-06: FATAL on park expiry).
      if (kind === "quota" && state.halted) {
        state.halted.parkedUntil = new Date(Date.now() + (config.quotaParkMs ?? 60 * 60_000)).toISOString();
        if (!state.halted.noted) {
          state.halted.noted = true;
          writeReviewNote(
            "quota",
            "LLM provider token grant exhausted (402) — parked, auto-retrying every ~10 min",
            `${reason}\n\nNo agent turns will run until each park expires, so nothing further is burning. Test turns are free (the provider rejects instantly). If the grant resets (free-tier window), the pipeline resumes by itself — no action needed.\nIf it does NOT reset, the options are: top up the provider grant, switch config.json models to another provider, or wait — the human decides; the pipeline keeps retrying every ~10 min either way.`,
          );
        }
        saveState(state);
        log(`Provider grant exhausted — parked until ${state.halted.parkedUntil} (auto-retry, no token burn).`);
        return;
      }

      // Recoverable failure ladder (human directive 2026-11-05: "I shouldn't
      // have to do anything about it" — the 15-minute cooldown is retired):
      //   failure #1 → write an incident note, retry immediately
      //   failure #2 → write a note, run a bounded recovery turn with the
      //                notes as input (planner-kind), retry
      //   failure #3+ → park the kind (10 min; 1 h for exhausted-rework
      //                 kinds) with a note for PM/human review, auto-retry
      const streak = ((state.failStreak ??= {})[kind] ?? 0) + 1;
      state.failStreak[kind] = streak;

      if (streak === 1) {
        state.halted = null;
        saveState(state);
        writeReviewNote(kind, `Recoverable failure (${kind}) — retrying immediately`, `Reason: ${reason}\n\nAction: the pipeline retried at once (no cooldown). If this note repeats, the ladder escalates: recovery turn, then a short park with automatic retries.`);
        log(`Recoverable failure (${kind}) — retrying immediately. Reason: ${reason}`);
      } else if (streak === 2) {
        state.halted = null;
        saveState(state);
        if (kind === "planner") {
          writeReviewNote(kind, `Planning failed twice — running a recovery turn`, `Reason: ${reason}\n\nAction: a bounded recovery turn re-runs the planner with these notes as input and a write-the-queue-NOW instruction.`);
          log(`Recoverable failure (${kind}) #2 — running planner recovery turn…`);
          const notes = latestReviewNote("planner") ?? reason;
          const rec = await turn("planner", { id: "PLANNER", title: "planning recovery", sessions: {} }, plannerRecoveryPrompt(config, notes), null, "plan-recovery");
          if (rec.ok) log("  recovery turn finished — retrying the pipeline");
          else log("  recovery turn failed — the ladder continues");
        } else {
          writeReviewNote(kind, `Repeat failure (${kind}) #${streak} — retrying`, `Reason: ${reason}\n\nAction: immediate retry; the kind parks for 10 min on the next failure, then retries automatically.`);
          log(`Recoverable failure (${kind}) #${streak} — retrying. Reason: ${reason}`);
        }
      } else {
        // Fresh attempt after a park expiry (halted cleared above): let it
        // through — re-parking here would crash on null and cancel the
        // attempt the expiry just allowed.
        if (!state.halted) {
          log(`Ladder (${kind}) streak ${streak} — post-expiry attempt proceeding. Reason: ${reason}`);
        } else {
          const parkMs = kind === "rework-exhausted" || kind === "pm-rejected" ? 60 * 60_000 : 10 * 60_000;
          state.halted.parkedUntil = new Date(Date.now() + parkMs).toISOString();
          saveState(state);
          writeReviewNote(
            kind,
            `${kind} failed ${streak}× — parked until ${state.halted.parkedUntil}`,
            `Reason: ${reason}\n\nAction: no further ${kind} attempts until the park expires (no token burn). The pipeline retries automatically; the PM and human can review this note — nothing is required from either unless the note shows a genuine decision is needed.`,
          );
          log(`Recoverable failure (${kind}) #${streak} — parked until ${state.halted.parkedUntil}. Reason: ${reason}`);
          return;
        }
      }
      // fall through into the normal loop below
    }
    if (state.halted && MODE === "once") {
      log(`Halted — refusing to run. Reason: ${state.halted.reason}`);
      return;
    }

    log(`Pre-flight: ensuring worktree at ${config.tree}…`);
    // A turn killed mid-build (quota, timeout) leaves uncommitted work on the
    // feature's branch; the builder's preserved session resumes exactly there,
    // so the pre-flight must allow that branch to be dirty instead of halting
    // (seen live 2026-11-06: a 402 during F-004's build turned into a
    // "worktree" hard stop that looped forever).
    const inflight = loadQueue().features.find((f) =>
      ["building", "testing", "pm"].includes(f.status),
    );
    const wt = ensureWorktree(config, log, {
      allowBranch: inflight ? `devteam/${inflight.id}` : null,
    });
    if (!wt.ok) {
      await halt(`Worktree setup failed: ${wt.error}`, "worktree");
      return;
    }

    const once = MODE === "once";
    let processedThisRun = 0;

    while (true) {
      if (loadState().halted) break; // halt may have been set inside a turn
      const s = loadState();

      if (!(await plannerPass(s))) {
        if (loadState().halted) break;
        if (s.plannerBlockedUntil && Date.parse(s.plannerBlockedUntil) > Date.now()) {
          // Planner legitimately reported nothing queueable — parked, cheap
          // cycle; run.cmd will wake us after the park expires.
          log(`Planner parked until ${s.plannerBlockedUntil} (QUEUE_BLOCKED) — idle.`);
          break;
        }
        await halt("Planner could not produce a runnable queue.", "planner");
        break;
      }

      queue = loadQueue();
      const feature = queue.features.find((f) => !["done", "rejected"].includes(f.status));
      if (!feature) {
        log("No actionable features.");
        break;
      }

      // F-056 (PROP-42): phase boundary — before spawning a new feature
      // session, surface a stale executing orchestrator in the report lane
      // (warn-only; the attestation's matchesRepo false is the trigger).
      flagStaleOrchestrator();

      const ok = await runFeature(s, feature);
      s.cyclesDone++;
      // Merge back what the turn wrote to disk (halt(), the ladder, and
      // recordTurnTokens all save fresh mid-turn; the stale cycle-start copy
      // must not clobber them — wipe class seen live 2026-11-06 for halted,
      // 2026-11-14 for the grant epoch).
      saveStateMerged(s);
      processedThisRun++;
      if (ok && ["done", "rejected"].includes(feature.status)) {
        // Real progress clears the failure ladder (streaks and parks) so a
        // later unrelated incident starts fresh at "retry immediately".
        s.failStreak = {};
        s.parkUntil = {};
        s.plannerBlockedUntil = null;
        saveStateMerged(s, ["failStreak", "parkUntil", "plannerBlockedUntil"]);
      }
      try {
        writeMorningReview(s);
      } catch {
        /* best effort */
      }
      if (!ok) break; // halted or fatal

      await optimizerPass(s);

      if (once && processedThisRun >= 1) {
        log("--once complete: one feature processed to a terminal state.");
        break;
      }
      if (config.maxFeaturesPerRun > 0 && processedThisRun >= config.maxFeaturesPerRun) {
        log(`maxFeaturesPerRun (${config.maxFeaturesPerRun}) reached.`);
        break;
      }
    }
  } finally {
    releaseLock(config);
    heartbeat(config, { action: "idle" });
  }
}

// Run the orchestrator only when executed directly. Importing run.mjs (e.g.
// test-deploy-hook.mjs exercising runDeployStep) must not start a pipeline —
// this guard is the minimum needed to keep run.mjs importable without side
// effects; behavior when run as a script is unchanged.
// Exit PROMPTLY once main() resolves — including every early `return` inside
// main (parked, hard-stop, status/approve/reject paths). A `return` inside the
// body's try block skips any code after the try/finally, so the old
// process.exit(0) there was unreachable on exactly the parked paths that need
// the wrapper to restart the loop. Merely returning instead leaves the process
// hanging on leaked handles (child pipes, keep-awake helper) with an idle
// heartbeat — seen live 2026-11-08 and again 2026-12-03. process.exit() runs
// the exit handlers (killAllChildren, stopKeepAwake) synchronously; run.cmd
// then restarts the loop within 60 s.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      logLine(config, `[run] FATAL unhandled: ${err?.stack ?? err}`);
      killAllChildren();
      releaseLock(config);
      process.exit(1);
    });
}

process.on("exit", () => {
  killAllChildren();
});
process.on("SIGINT", () => {
  killAllChildren();
  process.exit(130);
});
process.on("SIGTERM", () => {
  killAllChildren();
  process.exit(143);
});
