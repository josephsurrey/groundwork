/**
 * Tester boundary break-check for the verdict auto-extract (F-027, PROP-11).
 *
 * Complements test-verdict-extract.mjs (builder's 23 checks) with boundary,
 * ordering, and degenerate-input cases it does not cover:
 *   - MAX_EXTRACT_SPAN_CHARS (8192) at the exact inclusive boundary and one over;
 *     an oversized outer span must not hide a valid inner verdict; oversized
 *     spans must not burn the parse-attempt budget.
 *   - MAX_EXTRACT_ATTEMPTS (500): the 500th parse attempt is allowed, the 501st
 *     bails to null; exhaustion without any valid candidate terminates.
 *   - Innermost-first candidate order; first valid candidate wins in document order.
 *   - String-aware scanning: braces/escaped quotes/backslashes inside strings;
 *     a decoy span whose string content would derail a naive scanner.
 *   - Full enum coverage (PASS/FAIL; APPROVE/REJECT/ESCALATE) and near-miss enums.
 *   - Key-order permutation; empty object; kind confusion (test shape under "pm"
 *     and vice versa); non-string messages.
 *   - Through getVerdict: exact log line "  verdict extracted from final message
 *     (nudge saved)" / "  verdict file missing - nudging <agent>"; undefined/empty
 *     finalMessage falls back to the nudge; a corrupt (unparseable) verdict file
 *     on disk is replaced by a valid extract (recovery, not overwrite of a good file).
 *
 * Run: node devteam\scripts\test-verdict-extract-boundaries.mjs
 * Exit 0 = all checks pass; exit 1 = at least one check failed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, ensureDirs, logLine, readJsonIfExists, writeJsonAtomic } from "./lib/config.mjs";
import { extractVerdict, getVerdict, TEST_VERDICT_SHAPE, PM_VERDICT_SHAPE } from "./run.mjs";

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) {
    console.log(`PASS: ${name}`);
  } else {
    failures++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
};
// Key-order-insensitive comparison (extracted objects come from JSON.parse of
// text the agent wrote — key order is whatever the message used).
const canon = (o) => JSON.stringify(o, Object.keys(o ?? {}).sort());

const TEST_VERDICT = {
  verdict: "PASS",
  summary: "All acceptance criteria verified.",
  requiredFixes: [],
  humanReviewNeeded: false,
};
const TEST_VERDICT_FAIL = { ...TEST_VERDICT, verdict: "FAIL", summary: "needs work" };
const PM_VERDICT = {
  decision: "APPROVE",
  rationale: "Matches the spec; gates pass.",
  requiredChanges: [],
  nextStageOk: true,
  humanReviewNeeded: false,
  notes: "Retrieval optimization only.",
};

// ---- extractVerdict: span-size boundary (MAX_EXTRACT_SPAN_CHARS = 8192) ----
const paddedTo = (targetLen) => {
  const base = { verdict: "PASS", summary: "", requiredFixes: [], humanReviewNeeded: false };
  const baseLen = JSON.stringify(base).length;
  const v = { ...base, summary: "x".repeat(targetLen - baseLen) };
  const s = JSON.stringify(v);
  return { v, s };
};
{
  const at = paddedTo(8192); // span length == cap → allowed (inclusive)
  check("span-size guard: 8192-char span constructed exactly", at.s.length === 8192, String(at.s.length));
  check("span-size boundary: 8192 chars accepted", canon(extractVerdict(at.s, "test")) === canon(at.v));
  const over = paddedTo(8193); // span length == cap + 1 → skipped
  check("span-size boundary: 8193-char span skipped", extractVerdict(over.s, "test") === null);
  // An oversized outer span must not hide a valid inner verdict (inner emitted first).
  const nested = `Big wrapper: {"pad":"${"y".repeat(9000)}"} then the verdict: ${at.s}`;
  check("oversized outer span does not hide a valid inner verdict", canon(extractVerdict(nested, "test")) === canon(at.v));
  // Oversized spans must not burn the parse-attempt budget.
  const oversizedThenValid = "{big: ".concat('"', "z".repeat(8193), '"}') + " " + JSON.stringify(TEST_VERDICT);
  check("oversized spans do not consume parse attempts", canon(extractVerdict(oversizedThenValid, "test")) === canon(TEST_VERDICT));
}

// ---- extractVerdict: parse-attempt boundary (MAX_EXTRACT_ATTEMPTS = 500) ----
{
  const junk = "{junk} "; // one unparseable span per repeat
  const msg499 = junk.repeat(499) + JSON.stringify(TEST_VERDICT); // valid span = attempt 500 → allowed
  check("attempt boundary: 500th parse attempt allowed", canon(extractVerdict(msg499, "test")) === canon(TEST_VERDICT));
  const msg500 = junk.repeat(500) + JSON.stringify(TEST_VERDICT); // valid span = attempt 501 → bail
  check("attempt boundary: 501st parse attempt bails to null", extractVerdict(msg500, "test") === null);
  check("attempt exhaustion terminates (no valid candidate)", extractVerdict(junk.repeat(600), "test") === null);
}

// ---- extractVerdict: candidate order (innermost first; first valid wins) ----
{
  const outerWrapped = "Note: " + JSON.stringify({ wrapper: true, inner: TEST_VERDICT }) + " done.";
  check("innermost valid candidate wins inside a larger object", canon(extractVerdict(outerWrapped, "test")) === canon(TEST_VERDICT));
  const two = JSON.stringify(TEST_VERDICT_FAIL) + " and then " + JSON.stringify(TEST_VERDICT);
  check("first valid candidate in document order wins", canon(extractVerdict(two, "test")) === canon(TEST_VERDICT_FAIL));
}

// ---- extractVerdict: string-aware scanning ----
{
  const tricky = {
    ...TEST_VERDICT,
    summary: 'curly } brace { and "quotes" and \\ backslash',
  };
  const msg = "Here: " + JSON.stringify(tricky) + " bye.";
  check("braces/quotes/backslashes inside string values survive the scan", canon(extractVerdict(msg, "test")) === canon(tricky));
  // A naive (non-string-aware) scanner would mis-track this decoy span.
  const decoy = 'decoy {"a": "}"} then ' + JSON.stringify(TEST_VERDICT);
  check("decoy span containing a brace-in-string is skipped, verdict still found", canon(extractVerdict(decoy, "test")) === canon(TEST_VERDICT));
}

// ---- extractVerdict: enums, key order, degenerate inputs, kind confusion ----
{
  for (const v of ["PASS", "FAIL"]) {
    check(`test enum accepts ${v}`, extractVerdict(JSON.stringify({ ...TEST_VERDICT, verdict: v }), "test") !== null);
  }
  for (const bad of ["pass", "PASS ", "APPROVE"]) {
    check(`test enum rejects ${JSON.stringify(bad)}`, extractVerdict(JSON.stringify({ ...TEST_VERDICT, verdict: bad }), "test") === null);
  }
  for (const d of ["APPROVE", "REJECT", "ESCALATE"]) {
    check(`pm enum accepts ${d}`, extractVerdict(JSON.stringify({ ...PM_VERDICT, decision: d }), "pm") !== null);
  }
  for (const bad of ["approve", "APPROVED", "PASS"]) {
    check(`pm enum rejects ${JSON.stringify(bad)}`, extractVerdict(JSON.stringify({ ...PM_VERDICT, decision: bad }), "pm") === null);
  }
  const permuted = '{"humanReviewNeeded":false,"requiredFixes":[],"summary":"ok","verdict":"PASS"}';
  check("key-order permutation still matches the shape", extractVerdict(permuted, "test") !== null);
  check("empty object span rejected", extractVerdict("{}", "test") === null);
  check("no-brace message with array literal rejected", extractVerdict("data [1,2,3] end", "test") === null);
  check("kind confusion: test shape under pm is null", extractVerdict(JSON.stringify(TEST_VERDICT), "pm") === null);
  check("kind confusion: pm shape under test is null", extractVerdict(JSON.stringify(PM_VERDICT), "test") === null);
  check("non-string message (null) is null", extractVerdict(null, "test") === null);
  check("non-string message (object) is null", extractVerdict({ verdict: "PASS" }, "test") === null);
  check("unknown kind is null", extractVerdict(JSON.stringify(TEST_VERDICT), "review") === null);
  check("shape constants referenced by the validator are the exported ones", TEST_VERDICT_SHAPE.includes('"verdict": "PASS" | "FAIL"') && PM_VERDICT_SHAPE.includes('"decision": "APPROVE"|"REJECT"|"ESCALATE"'));
}

// ---- getVerdict integration: exact log lines, degenerate finalMessage, corrupt file ----
const sandbox = mkdtempSync(join(tmpdir(), "gv-f027-boundaries-"));
const cfg = loadConfig({ state: join(sandbox, "state"), workspace: join(sandbox, "workspace"), tree: sandbox });
ensureDirs(cfg);
const logLines = [];
const log = (m) => {
  logLines.push(m);
  logLine(cfg, `[run] ${m}`);
};
try {
  const stubTurn = async (agent) => ({ ok: true, sessionId: `stub-${agent}`, text: "" });
  const ctx = () => ({ config: cfg, log, turn: stubTurn });

  // (i) success path logs the exact AC line, into the sandbox's orchestrator.log too.
  logLines.length = 0;
  const fA = { id: "F-911" };
  const fileA = join(cfg.workspace, "features", fA.id, "test-verdict.json");
  const vA = await getVerdict("tester", fA, "test", "Done.\n```json\n" + JSON.stringify(TEST_VERDICT, null, 2) + "\n```\nTEST_REPORT_WRITTEN", ctx());
  check("integration: verdict extracted from a fenced message", canon(vA) === canon(TEST_VERDICT));
  check("integration: exact AC log line emitted", logLines.includes("  verdict extracted from final message (nudge saved)"), JSON.stringify(logLines));

  // (ii) undefined / empty finalMessage → nudge path (old behavior, no crash).
  logLines.length = 0;
  const fB = { id: "F-912" };
  await getVerdict("tester", fB, "test", undefined, ctx());
  check("undefined finalMessage falls back to the nudge", logLines.includes("  verdict file missing - nudging tester"), JSON.stringify(logLines));
  logLines.length = 0;
  const fB2 = { id: "F-913" };
  await getVerdict("tester", fB2, "test", "", ctx());
  check("empty finalMessage falls back to the nudge", logLines.includes("  verdict file missing - nudging tester"), JSON.stringify(logLines));

  // (iii) FAIL verdicts extract too (a legitimate FAIL is recorded, not re-asked).
  const fC = { id: "F-914" };
  const vC = await getVerdict("tester", fC, "test", JSON.stringify(TEST_VERDICT_FAIL), ctx());
  check("FAIL test verdict extracts and is recorded", canon(vC) === canon(TEST_VERDICT_FAIL));
  check("FAIL verdict file on disk matches", canon(readJsonIfExists(join(cfg.workspace, "features", fC.id, "test-verdict.json"))) === canon(TEST_VERDICT_FAIL));

  // (iv) corrupt file on disk + valid message: extraction replaces the unusable
  // file (writeJsonAtomic is atomic, so corruption is unlikely but recovery is
  // the right behavior — and it documents that "never overwrites" applies to
  // VALID files only).
  const fD = { id: "F-915" };
  const fileD = join(cfg.workspace, "features", fD.id, "pm-verdict.json");
  writeJsonAtomic(fileD, { broken: true });
  const raw = await import("node:fs");
  raw.writeFileSync(fileD, "{not valid json", "utf8");
  const vD = await getVerdict("pm", fD, "pm", JSON.stringify(PM_VERDICT), ctx());
  check("corrupt file replaced by a valid extract", canon(vD) === canon(PM_VERDICT) && canon(readJsonIfExists(fileD)) === canon(PM_VERDICT));

  // (v) oversized-span message through getVerdict → nudge path, no file written.
  logLines.length = 0;
  const fE = { id: "F-916" };
  const fileE = join(cfg.workspace, "features", fE.id, "test-verdict.json");
  const over = paddedTo(8193);
  let nudged = 0;
  const vE = await getVerdict("tester", fE, "test", `Verdict follows: ${over.s}`, {
    config: cfg,
    log,
    turn: async () => {
      nudged++;
      return { ok: true, sessionId: "stub", text: "" };
    },
  });
  check("oversized span through getVerdict: no file written, nudge ran", vE === null && readJsonIfExists(fileE) === null && nudged === 1);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll verdict-extract boundary break-checks passed.");
