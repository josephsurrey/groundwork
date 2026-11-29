import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Mechanical verification gates. The tester agent runs these itself; the
 * orchestrator re-runs them independently before acting on a PM APPROVE
 * (trust but verify — an agent's claim is never the merge criterion).
 */

export const GATE_SETS = {
  cheap: ["lint", "typecheck", "secret-scan"],
  full: ["lint", "typecheck", "test", "secret-scan", "smoke"],
};

export function runGate(treePath, name, timeoutMs = 900_000) {
  const result = spawnSync("cmd", ["/c", "pnpm", name], {
    cwd: treePath,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const tail = output.split(/\r?\n/).filter(Boolean).slice(-40).join("\n");
  const parsed = parseGateOutput(name, output);
  return {
    name,
    ok: result.status === 0 && !result.error,
    exitCode: result.status,
    timedOut: result.error?.code === "ETIMEDOUT",
    tail,
    ...parsed,
  };
}

function parseGateOutput(name, output) {
  const summary = {};
  if (name === "test") {
    // vitest 5 default reporter: " Tests  384 passed (384)" or per-file lines.
    const passed = output.match(/Tests\s+(\d+)\s+passed/i);
    const failed = output.match(/Tests\s+(\d+)\s+failed/i);
    summary.unitPassed = passed ? Number(passed[1]) : null;
    summary.unitFailed = failed ? Number(failed[1]) : null;
  }
  if (name === "smoke") {
    const smoke = output.match(/SMOKE:(\{.*\})/);
    if (smoke) {
      try {
        const parsed = JSON.parse(smoke[1]);
        summary.smokeOk = parsed.ok === true;
        summary.smokeChecks = parsed.checks;
      } catch {
        summary.smokeOk = false;
      }
    }
  }
  return summary;
}

export function runGates(treePath, set = "full", timeoutMs = 900_000) {
  const names = GATE_SETS[set] ?? set;
  return names.map((n) => runGate(treePath, n, timeoutMs));
}

export function gatesSummary(results) {
  return results.map((r) => ({
    name: r.name,
    ok: r.ok,
    ...(r.unitPassed !== undefined ? { unitPassed: r.unitPassed, unitFailed: r.unitFailed } : {}),
    ...(r.smokeOk !== undefined ? { smokeOk: r.smokeOk, smokeChecks: r.smokeChecks } : {}),
  }));
}

export function allGatesOk(results) {
  return results.every((r) => r.ok);
}

/** Locate the Electron binary inside the worktree (pnpm layout aware). */
export function findElectronBinary(treePath) {
  const candidates = [
    join(treePath, "apps", "desktop", "node_modules", "electron", "dist", "electron.exe"),
    join(treePath, "node_modules", ".pnpm", "electron@45.2.1_supports-color@7.2.0", "node_modules", "electron", "dist", "electron.exe"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}
