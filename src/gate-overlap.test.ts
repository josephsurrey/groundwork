import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// F-052 (PROP-30): gate-all.mjs overlaps the fast, artifact-free trio (lint,
// typecheck, secret-scan) via Promise.all while test and smoke stay serial.
// The existing file-text guards (gates.test.ts, gate-cache-guard.test.ts, both
// unmodified) pin the delegation and cache-write invariants; these tests pin
// the BEHAVIOR in a sandbox instead of spawning the real gates:
//
//   * a private copy of scripts/gate-all.mjs runs against a stub `pnpm` (a
//     PATH shim), so every gate is fast and deterministic;
//   * the stub writes start/end markers to a shared log. In the pass scenario
//     lint WAITs (bounded) for typecheck's start marker, so the log order
//     start:typecheck < end:lint is only reachable when the trio actually
//     overlaps — a serialized trio times the wait out and the assertion fails;
//   * the fail scenario makes typecheck fail while secret-scan WAITs
//     (bounded) for lint's end marker, pinning that a fast-gate failure lets
//     the whole trio settle (no hang, no sibling abort) before the tail +
//     skip decision, and that gates-last.json is never written on a failure.
//
// Each sandbox is a fresh `git init`+commit tree so the PROP-3 cache path
// (rev-parse HEAD + porcelain, GV_DEVTEAM_CONFIG workspace) is exercised for
// real. No image or PDF file is read (text-only working agreement).

const GATE_ALL_SOURCE = readFileSync(
  new URL("../scripts/gate-all.mjs", import.meta.url),
  "utf8",
);
const GATES = ["lint", "typecheck", "test", "secret-scan", "smoke"] as const;
const TIMEOUT_MS = 60_000;

// F-064 rework 2 (2026-12-05): each test below blocks this worker's event
// loop for the stub trio's whole schedule (runGateAll's spawnSync child,
// tens of seconds). Vitest streams task updates worker→main over a birpc
// channel with a fixed 5 s timeout: an update in flight when the child
// blocks the loop expires while it runs — Node's timers phase fires the
// expiry BEFORE the already-arrived queued response is processed —
// surfacing as the unhandled "[vitest-worker]: Timeout calling
// onTaskUpdate" that fails the gate with every assertion passing (observed
// live: exactly 1 error per loaded run, 83/83 files, 1235 passed;
// reproduced on devteam/main by the F-064 tester). A macrotask yield at
// test start lets the loop run while the in-flight response lands and its
// timer cancels BEFORE the first block. Timing-only: no assertion changes
// (98a3549/28f0461 load-stability precedent).
const RPC_SETTLE_MS = 500;
const settleWorkerRpc = () =>
  new Promise((resolve) => setTimeout(resolve, RPC_SETTLE_MS));

// The stub `pnpm` behind the PATH shim. Scenario knobs arrive via env (JSON):
// GATE_STUB_WAIT maps a gate to a log marker it must see before finishing
// (bounded at 10s, so a wrong scheduling fails the assertions, never hangs),
// GATE_STUB_FAIL lists gates that print 40 output lines and exit 1.
const STUB_SOURCE = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const gate = process.argv[2];
const log = join(process.env.GATE_STUB_DIR ?? ".", "stub-log.txt");
const append = (line) => appendFileSync(log, line + "\\n");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitMap = JSON.parse(process.env.GATE_STUB_WAIT ?? "{}");
const failing = JSON.parse(process.env.GATE_STUB_FAIL ?? "[]");

append("start:" + gate);
const waitFor = waitMap[gate];
if (waitFor) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const text = existsSync(log) ? readFileSync(log, "utf8") : "";
    if (text.includes(waitFor)) break;
    sleep(25);
  }
}
append("end:" + gate);

if (failing.includes(gate)) {
  for (let i = 1; i <= 40; i++) console.log("line-" + String(i).padStart(2, "0") + "-of-" + gate);
  process.exitCode = 1;
} else {
  if (gate === "test") console.log("     Tests  5 passed (5)");
  if (gate === "smoke") console.log('SMOKE:{"checks":5,"failed":0}');
}
`;

const SANDBOXES: string[] = [];
afterAll(() => {
  for (const root of SANDBOXES) rmSync(root, { recursive: true, force: true });
});

function buildSandbox(name: string, waitMap: Record<string, string>, failing: string[]) {
  const root = mkdtempSync(join(tmpdir(), `gate-overlap-${name}-`));
  SANDBOXES.push(root);
  const repo = join(root, "repo");
  const out = join(root, "out");
  const shim = join(root, "shim");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(out, { recursive: true });
  mkdirSync(shim, { recursive: true });
  writeFileSync(join(repo, "scripts", "gate-all.mjs"), GATE_ALL_SOURCE, "utf8");
  writeFileSync(join(shim, "pnpm.cmd"), '@echo off\r\nnode "%~dp0gate-stub.mjs" %*\r\n', "utf8");
  writeFileSync(join(shim, "gate-stub.mjs"), STUB_SOURCE, "utf8");
  const configPath = join(root, "config.json");
  writeFileSync(configPath, JSON.stringify({ workspace: out }), "utf8");
  // A fresh committed tree, so the cache path sees a HEAD and porcelain-empty
  // status (dirty: false) for real.
  const git = (args: string[]) =>
    spawnSync(
      "git",
      ["-c", "user.email=gate@example", "-c", "user.name=gate", ...args],
      { cwd: repo, encoding: "utf8", windowsHide: true },
    );
  expect(git(["init"]).status).toBe(0);
  expect(git(["add", "-A"]).status).toBe(0);
  expect(git(["commit", "--allow-empty", "-m", "sandbox"]).status).toBe(0);
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") delete env[key];
  }
  env.PATH = `${shim}${delimiter}${process.env.PATH ?? process.env.Path ?? ""}`;
  env.GV_DEVTEAM_CONFIG = configPath;
  env.GATE_STUB_DIR = out;
  env.GATE_STUB_WAIT = JSON.stringify(waitMap);
  env.GATE_STUB_FAIL = JSON.stringify(failing);
  return { repo, out, env };
}

function runGateAll(sandbox: { repo: string; env: NodeJS.ProcessEnv }) {
  return spawnSync("node", [join(sandbox.repo, "scripts", "gate-all.mjs")], {
    cwd: sandbox.repo,
    env: sandbox.env,
    encoding: "utf8",
    windowsHide: true,
    timeout: TIMEOUT_MS,
  });
}

describe("gate-all.mjs overlapped fast trio (F-052, PROP-30)", () => {
  it(
    "overlaps the trio, emits PASS lines in GATES order, and caches on full pass",
    async () => {
      await settleWorkerRpc();
      const sandbox = buildSandbox(
        "pass",
        { lint: "start:typecheck", "secret-scan": "end:lint" },
        [],
      );
      const result = runGateAll(sandbox);
      expect(result.status).toBe(0);
      const stdout = (result.stdout ?? "").replace(/\r\n/g, "\n");
      // Output schedule: the trio's PASS lines keep their GATES-relative order
      // (lint, typecheck, secret-scan) once the trio settles, then the serial
      // pair follows. test sits at GATES index 2 but runs after the whole
      // trio, so the output order is the schedule below, not the raw array.
      const outputOrder = ["lint", "typecheck", "secret-scan", "test", "smoke"] as const;
      let at = -1;
      for (const gate of outputOrder) {
        const idx = stdout.indexOf(`PASS ${gate} `);
        expect(idx, `missing PASS line for ${gate}`).toBeGreaterThan(at);
        at = idx;
      }
      // Contract lines preserved: vitest totals passthrough and SMOKE JSON.
      expect(stdout).toContain("Tests  5 passed (5)");
      expect(stdout).toContain('SMOKE:{"checks":5,"failed":0}');
      // Overlap evidence: the rendezvous makes this log order unreachable for
      // a serialized trio (lint would time its 10s wait out and finish first).
      const log = readFileSync(join(sandbox.out, "stub-log.txt"), "utf8");
      expect(log.indexOf("start:typecheck")).toBeLessThan(log.indexOf("end:lint"));
      expect(log.indexOf("end:lint")).toBeLessThan(log.indexOf("end:secret-scan"));
      // F-031 semantics: the cache is written after the fully passing run, for
      // the clean sandbox tree, with exactly the five per-gate entries.
      const cache = JSON.parse(readFileSync(join(sandbox.out, "gates-last.json"), "utf8")) as {
        dirty: boolean;
        gates: Record<string, { exit: number }>;
      };
      expect(cache.dirty).toBe(false);
      // Set membership, not order: the cache lists the trio first (it settles
      // first), so the per-gate key order is the run schedule, not the array.
      expect(Object.keys(cache.gates).sort()).toEqual([...GATES].sort());
      expect(GATES.every((gate) => cache.gates[gate].exit === 0)).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "a fast-gate failure prints the unchanged tail, settles the trio, skips the rest, writes no cache",
    async () => {
      await settleWorkerRpc();
      const sandbox = buildSandbox(
        "fail",
        { lint: "start:typecheck", "secret-scan": "end:lint" },
        ["typecheck"],
      );
      const result = runGateAll(sandbox);
      expect(result.status).toBe(1);
      const stdout = (result.stdout ?? "").replace(/\r\n/g, "\n");
      const stderr = (result.stderr ?? "").replace(/\r\n/g, "\n");
      // The sibling that finished before the failure still prints PASS; the
      // failing gate prints FAIL with its ~30-line tail (of 40 stub lines).
      expect(stdout).toContain("PASS lint ");
      expect(stdout).not.toContain("PASS typecheck");
      expect(stderr).toContain("FAIL typecheck");
      expect(stderr).toContain("--- last 30 line(s) of typecheck output ---");
      expect(stderr).toContain("line-40-of-typecheck");
      expect(stderr).not.toContain("line-05-of-typecheck");
      // The whole trio settled (secret-scan's bounded wait resolved) — no
      // hang, no sibling abort — while the serial gates never started.
      const log = readFileSync(join(sandbox.out, "stub-log.txt"), "utf8");
      expect(log).toContain("end:typecheck");
      expect(log).toContain("end:secret-scan");
      expect(log).not.toContain("start:test");
      expect(log).not.toContain("start:smoke");
      // F-031 semantics: a failed run never publishes gates-last.json.
      expect(existsSync(join(sandbox.out, "gates-last.json"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "a serial-stage failure (test) emits the trio's PASS lines, then the tail, and skips smoke",
    async () => {
      await settleWorkerRpc();
      const sandbox = buildSandbox(
        "serial-fail",
        { lint: "start:typecheck", "secret-scan": "end:lint" },
        ["test"],
      );
      const result = runGateAll(sandbox);
      expect(result.status).toBe(1);
      const stdout = (result.stdout ?? "").replace(/\r\n/g, "\n");
      const stderr = (result.stderr ?? "").replace(/\r\n/g, "\n");
      // The settled trio still prints all three PASS lines before the serial
      // stage's failure — the schedule is unchanged by a later gate failing.
      expect(stdout.indexOf("PASS lint ")).toBeGreaterThan(-1);
      expect(stdout.indexOf("PASS typecheck ")).toBeGreaterThan(stdout.indexOf("PASS lint "));
      expect(stdout.indexOf("PASS secret-scan ")).toBeGreaterThan(
        stdout.indexOf("PASS typecheck "),
      );
      expect(stderr).toContain("FAIL test");
      expect(stderr).toContain("--- last 30 line(s) of test output ---");
      expect(stderr).toContain("line-40-of-test");
      // A failed test gate must not pass through vitest totals (emitPass never
      // ran for it).
      expect(stdout).not.toContain("Tests");
      // smoke is the remaining gate: skipped, and no cache write.
      const log = readFileSync(join(sandbox.out, "stub-log.txt"), "utf8");
      expect(log).not.toContain("start:smoke");
      expect(existsSync(join(sandbox.out, "gates-last.json"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "two failing trio members: the first failure in GATES order is reported, settled siblings still print PASS",
    async () => {
      await settleWorkerRpc();
      const sandbox = buildSandbox(
        "multi-fail",
        { typecheck: "end:secret-scan" },
        ["secret-scan"],
      );
      const result = runGateAll(sandbox);
      expect(result.status).toBe(1);
      const stdout = (result.stdout ?? "").replace(/\r\n/g, "\n");
      const stderr = (result.stderr ?? "").replace(/\r\n/g, "\n");
      // secret-scan fails fast while typecheck (still passing) waits for its
      // end marker — completion order would report secret-scan BEFORE
      // typecheck's PASS; the GATES-order loop emits PASS typecheck anyway.
      expect(stdout).toContain("PASS lint ");
      expect(stdout).toContain("PASS typecheck ");
      expect(stderr).toContain("FAIL secret-scan");
      expect(stderr).toContain("--- last 30 line(s) of secret-scan output ---");
      expect(stderr).toContain("line-40-of-secret-scan");
      // The other member never gets a FAIL line (first failure wins, exit 1).
      expect(stderr).not.toContain("FAIL typecheck");
      expect(stderr).not.toContain("FAIL lint");
      // Whole trio settled (no hang), serial gates never started, no cache.
      const log = readFileSync(join(sandbox.out, "stub-log.txt"), "utf8");
      expect(log).toContain("end:typecheck");
      expect(log).toContain("end:secret-scan");
      expect(log).not.toContain("start:test");
      expect(log).not.toContain("start:smoke");
      expect(existsSync(join(sandbox.out, "gates-last.json"))).toBe(false);
    },
    TIMEOUT_MS,
  );
});
