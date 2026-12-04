// Aggregate gate runner: runs the five dev-team gates via the existing
// package.json scripts (no gate logic duplicated here). lint, typecheck and
// secret-scan overlap (PROP-30: independent, fast and artifact-free); test
// then smoke run in sequence after the trio settles — both compile/serve, and
// CPU contention is a plausible flake source for the timing-sensitive
// sync-race guard suite. PASS lines emit in GATES array order after the trio
// settles, so the output ordering is stable despite concurrent execution.
// On PASS: exactly one `PASS <gate> <time>` line per gate plus the vitest
// totals line and the SMOKE:{...} JSON line, exit 0 — and the result is
// cached to <workspace>/gates-last.json (PROP-3) so a later stage facing the
// exact same clean tree may cite it instead of re-running. On FAIL: prints the
// failing gate's last ~30 lines and exits non-zero; later gates do not run and
// the cache file is left untouched (a stale file fails the treeHead match).
// Gate definitions themselves live in package.json and stay untouched.
import { spawn, spawnSync } from "node:child_process";
import process from "node:process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const GATES = ["lint", "typecheck", "test", "secret-scan", "smoke"];
// PROP-30: the fast, artifact-free trio runs concurrently; the rest (test,
// smoke) stay serial, and PASS lines keep GATES array order either way.
const OVERLAPPED = ["lint", "typecheck", "secret-scan"];
const SERIAL_GATES = GATES.filter((gate) => !OVERLAPPED.includes(gate));
const FAIL_TAIL_LINES = 30;
const TREE_ROOT = fileURLToPath(new URL("..", import.meta.url));

// The cache lives in the dev-team workspace (the worktree's parent directory
// in the standard layout). The shared config.json is the single source of
// paths for every devteam script (lib/config.mjs convention, including the
// GV_DEVTEAM_CONFIG escape hatch), so it overrides the sibling default.
const configPath = process.env.GV_DEVTEAM_CONFIG ?? join(TREE_ROOT, "..", "config.json");
let workspace = join(TREE_ROOT, "..", "workspace");
try {
  const configured = JSON.parse(readFileSync(configPath, "utf8")).workspace;
  if (configured) workspace = configured;
} catch {
  /* no readable config file — keep the sibling-layout default */
}

function runGate(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn("cmd", ["/c", "pnpm", name], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let bytes = 0;
    child.stdout.on("data", (chunk) => {
      output += chunk;
      bytes += chunk.length;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
      bytes += chunk.length;
    });
    child.on("exit", (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ code: code ?? 1, seconds, output, bytes });
    });
    child.on("error", (err) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ code: 1, seconds, output: `could not spawn pnpm ${name}: ${err.message}`, bytes });
    });
  });
}

// The totals line(s) vitest prints after a run, e.g. "     Tests  21 passed (21)".
// Vitest emits ANSI colour codes even when piped, so strip them before matching
// and before echoing the line.
const ANSI = /\x1b\[[0-9;]*m/g;

function vitestTotals(output) {
  return output
    .split(/\r?\n/)
    .map((line) => line.replace(ANSI, ""))
    .filter((line) => /^\s*Tests\s+\d+\s+(passed|failed)\b/.test(line));
}

function gitOut(args) {
  const result = spawnSync("git", args, { cwd: TREE_ROOT, encoding: "utf8", windowsHide: true });
  return result.status === 0 ? (result.stdout ?? "") : null;
}

// PROP-3 cache, written only after a fully passing run: which exact tree the
// result belongs to (HEAD + clean/dirty at write time), per-gate exit code,
// duration and output size, and the ISO write time. A later stage may cite
// this file instead of re-running the five gates only when HEAD is unchanged
// and the tree is still clean — anything else must re-run (prompt templates).
function writeGateCache(results) {
  const treeHead = gitOut(["rev-parse", "HEAD"])?.trim();
  if (!treeHead) {
    console.error("gates-last.json not written: git rev-parse HEAD failed");
    return;
  }
  const dirty = (gitOut(["status", "--porcelain"]) ?? "").trim().length > 0;
  const cache = {
    treeHead,
    dirty,
    gates: Object.fromEntries(
      results.map((r) => [r.name, { exit: r.code, dur_s: Number(r.seconds), out_bytes: r.bytes }]),
    ),
    at: new Date().toISOString(),
  };
  const file = join(workspace, "gates-last.json");
  // Temp + rename, so a power cut never leaves a half-file that could pass the
  // treeHead match (same pattern as lib/config.mjs writeJsonAtomic). The cache
  // is best-effort: the gates have already passed, so a write failure must not
  // fail the run.
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, JSON.stringify(cache, null, 2), "utf8");
    renameSync(tmp, file);
    console.error(`gates-last.json written (treeHead ${treeHead.slice(0, 12)}, dirty: ${dirty})`);
  } catch (err) {
    console.error(`gates-last.json not written: ${err.message}`);
  }
}

const results = [];

// On a gate failure: print the tail and exit — write NOTHING, so a cache left
// over from an older passing tree stays stale and fails the treeHead match.
function printFailTail(gate, seconds, output) {
  console.error(`FAIL ${gate} ${seconds}s`);
  const lines = output.split(/\r?\n/);
  console.error(`--- last ${FAIL_TAIL_LINES} line(s) of ${gate} output ---`);
  console.error(lines.slice(-FAIL_TAIL_LINES).map((line) => line.replace(ANSI, "")).join("\n"));
}

function emitPass(gate, { code, seconds, output, bytes }) {
  console.log(`PASS ${gate} ${seconds}s`);
  if (gate === "test") {
    for (const line of vitestTotals(output)) console.log(line.trim());
  }
  if (gate === "smoke") {
    const smokeLine = output.split(/\r?\n/).find((line) => line.startsWith("SMOKE:"));
    if (smokeLine) console.log(smokeLine);
  }
  results.push({ name: gate, code, seconds, bytes });
}

// runGate never rejects, so Promise.all always settles the whole overlapped
// trio before any pass/fail decision below — a trio member's failure must not
// hang on its siblings, and the skip decision happens once all three are in.
const trioSettled = await Promise.all(OVERLAPPED.map((gate) => runGate(gate)));
for (let i = 0; i < OVERLAPPED.length; i++) {
  const gate = OVERLAPPED[i];
  const { code, seconds, output, bytes } = trioSettled[i];
  if (code !== 0) {
    printFailTail(gate, seconds, output);
    process.exit(1);
  }
  emitPass(gate, { code, seconds, output, bytes });
}

for (const gate of SERIAL_GATES) {
  const { code, seconds, output, bytes } = await runGate(gate);
  if (code !== 0) {
    printFailTail(gate, seconds, output);
    process.exit(1);
  }
  emitPass(gate, { code, seconds, output, bytes });
}

writeGateCache(results);
