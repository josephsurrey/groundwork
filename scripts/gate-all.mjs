// Aggregate gate runner: runs lint → typecheck → test → secret-scan → smoke
// in sequence, via the existing package.json scripts (no gate logic duplicated
// here). On PASS: exactly one `PASS <gate> <time>` line per gate plus the
// vitest totals line and the SMOKE:{...} JSON line, exit 0. On FAIL: prints
// the failing gate's last ~30 lines and exits non-zero; later gates do not
// run. Gate definitions themselves live in package.json and stay untouched.
import { spawn } from "node:child_process";
import process from "node:process";

const GATES = ["lint", "typecheck", "test", "secret-scan", "smoke"];
const FAIL_TAIL_LINES = 30;

function runGate(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn("cmd", ["/c", "pnpm", name], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("exit", (code) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ code: code ?? 1, seconds, output });
    });
    child.on("error", (err) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ code: 1, seconds, output: `could not spawn pnpm ${name}: ${err.message}` });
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

for (const gate of GATES) {
  const { code, seconds, output } = await runGate(gate);
  if (code !== 0) {
    console.error(`FAIL ${gate} ${seconds}s`);
    const lines = output.split(/\r?\n/);
    console.error(`--- last ${FAIL_TAIL_LINES} line(s) of ${gate} output ---`);
    console.error(lines.slice(-FAIL_TAIL_LINES).map((line) => line.replace(ANSI, "")).join("\n"));
    process.exit(1);
  }
  console.log(`PASS ${gate} ${seconds}s`);
  if (gate === "test") {
    for (const line of vitestTotals(output)) console.log(line.trim());
  }
  if (gate === "smoke") {
    const smokeLine = output.split(/\r?\n/).find((line) => line.startsWith("SMOKE:"));
    if (smokeLine) console.log(smokeLine);
  }
}
