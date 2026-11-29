/**
 * Break-check for the deploy hook (M0 Task 2, brief step 6).
 *
 * Exercises runDeployStep (exported from run.mjs) in both config branches:
 *   1. deploy enabled + command that exits non-zero
 *      → { ok: false, reason: "deploy-failed" } — the caller HALTs on this.
 *   2. deploy disabled → { ok: true, skipped: true } with
 *      "deploy skipped (disabled)" logged; the pipeline continues.
 * Also checks the absent-deploy-block case (treated like disabled).
 *
 * Run: node devteam\scripts\test-deploy-hook.mjs
 * Exit 0 = all checks pass; exit 1 = at least one check failed.
 */
import { runDeployStep } from "./run.mjs";

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) {
    console.log(`PASS: ${name}`);
  } else {
    failures++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

// 1. Enabled, command exits non-zero → deploy-failed (returned, not thrown;
//    the orchestrator's merge path turns this into a HALT).
const log1 = [];
const fail = runDeployStep(
  { tree: process.cwd(), deploy: { enabled: true, command: "cmd /c exit 1" } },
  { log: (m) => log1.push(m) },
);
check("failing deploy command returns ok:false", fail.ok === false, JSON.stringify(fail));
check("failing deploy command reason is deploy-failed", fail.reason === "deploy-failed", JSON.stringify(fail));
check("failing deploy command is not skipped", fail.skipped === false, JSON.stringify(fail));

// 2. Disabled → skipped, ok:true, exact "deploy skipped (disabled)" logged.
const log2 = [];
const skip = runDeployStep(
  { tree: process.cwd(), deploy: { enabled: false } },
  { log: (m) => log2.push(m) },
);
check("disabled deploy returns ok:true", skip.ok === true, JSON.stringify(skip));
check("disabled deploy returns skipped:true", skip.skipped === true, JSON.stringify(skip));
check("disabled deploy logs 'deploy skipped (disabled)'", log2.includes("deploy skipped (disabled)"), JSON.stringify(log2));

// 3. Absent deploy block behaves like disabled (defensive against old configs).
const log3 = [];
const absent = runDeployStep({ tree: process.cwd() }, { log: (m) => log3.push(m) });
check("absent deploy block returns ok:true + skipped:true", absent.ok === true && absent.skipped === true, JSON.stringify(absent));
check("absent deploy block logs 'deploy skipped (disabled)'", log3.includes("deploy skipped (disabled)"), JSON.stringify(log3));

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll deploy-hook break-checks passed.");
