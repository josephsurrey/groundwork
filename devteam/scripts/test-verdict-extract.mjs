/**
 * Break-check for the verdict auto-extract (F-027, PROP-11).
 *
 * Exercises extractVerdict + getVerdict (exported from run.mjs) against a
 * sandboxed workspace (its own temp dir + its own orchestrator.log via the
 * same logLine machinery), with turn() stubbed — no LLM calls:
 *   1. A final message containing a valid verdict JSON → the verdict file is
 *      written and NO nudge turn is spawned ("verdict extracted from final
 *      message (nudge saved)").
 *   2. A final message without a valid verdict JSON → the existing nudge path
 *      runs exactly as before (one `${kind}-nudge` turn with the nudgeVerdict
 *      prompt; "verdict file missing - nudging <agent>").
 *   3. Poisoned extracts (wrong enum, missing/extra fields, wrong types, bare
 *      prose braces) fail the shape constants, are discarded, and the nudge
 *      path runs — a poisoned extract can never approve a feature.
 *   4. A verdict file already on disk is left untouched (no extract, no nudge).
 *
 * Run: node devteam\scripts\test-verdict-extract.mjs
 * Exit 0 = all checks pass; exit 1 = at least one check failed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, ensureDirs, logLine, readJsonIfExists, writeJsonAtomic } from "./lib/config.mjs";
import { nudgeVerdict } from "./lib/prompts.mjs";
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

const sandbox = mkdtempSync(join(tmpdir(), "gv-f027-check-"));
const cfg = loadConfig({ state: join(sandbox, "state"), workspace: join(sandbox, "workspace"), tree: sandbox });
ensureDirs(cfg);
// Same `[run] ...` log format as the pipeline, into the sandbox's own
// orchestrator.log — the evidence lines quoted in the build report come from
// here (stdout echoes every line).
const log = (m) => logLine(cfg, `[run] ${m}`);

const feature = { id: "F-901", title: "break-check feature", kind: "build", milestone: "infra" };
const stubTurn = async (agent, _feature, prompt, _sessionId, phase) => {
  nudgeCalls.push({ agent, phase, prompt });
  return { ok: true, sessionId: `stub-${agent}`, text: "" };
};
let nudgeCalls = [];
const context = () => ({ config: cfg, log, turn: stubTurn });

const TEST_VERDICT = {
  verdict: "PASS",
  summary: "All gates pass; F-901 acceptance criteria met.",
  requiredFixes: [],
  humanReviewNeeded: false,
};
const PM_VERDICT = {
  decision: "APPROVE",
  rationale: "Implementation matches the spec; gates pass.",
  requiredChanges: [],
  nextStageOk: true,
  humanReviewNeeded: false,
  notes: "Retrieval optimization only.",
};

try {
  // 0. extractVerdict unit checks: fences and prose are fine; non-JSON is not.
  const fenced = "I verified everything.\n\n```json\n" + JSON.stringify(TEST_VERDICT, null, 2) + "\n```\n\nTEST_REPORT_WRITTEN";
  check("extractVerdict finds a fenced test verdict", JSON.stringify(extractVerdict(fenced, "test")) === JSON.stringify(TEST_VERDICT), JSON.stringify(extractVerdict(fenced, "test")));
  const prose = `Verdict: all good.\n\n${JSON.stringify(PM_VERDICT, null, 2)}\n\nPM_VERDICT_WRITTEN`;
  check("extractVerdict finds a PM verdict in prose", JSON.stringify(extractVerdict(prose, "pm")) === JSON.stringify(PM_VERDICT), JSON.stringify(extractVerdict(prose, "pm")));
  check("extractVerdict returns null for a message without braces", extractVerdict("All done. TEST_REPORT_WRITTEN", "test") === null);
  check("extractVerdict returns null for unquoted pseudo-JSON", extractVerdict("Summary: { verdict: PASS }", "test") === null);

  // 1. Valid verdict in the final message → file written, NO nudge turn.
  nudgeCalls = [];
  const fileA = join(cfg.workspace, "features", feature.id, "test-verdict.json");
  const verdictA = await getVerdict("tester", feature, "test", fenced, context());
  check("path (a): verdict file written", JSON.stringify(readJsonIfExists(fileA)) === JSON.stringify(TEST_VERDICT), JSON.stringify(readJsonIfExists(fileA)));
  check("path (a): returned verdict matches the message", JSON.stringify(verdictA) === JSON.stringify(TEST_VERDICT), JSON.stringify(verdictA));
  check("path (a): no nudge turn spawned", nudgeCalls.length === 0, JSON.stringify(nudgeCalls));

  // 2. No valid verdict in the message → the existing nudge path runs.
  nudgeCalls = [];
  const featureB = { ...feature, id: "F-902" };
  const fileB = join(cfg.workspace, "features", featureB.id, "pm-verdict.json");
  const verdictB = await getVerdict("pm", featureB, "pm", "Checked it; looks fine. PM_VERDICT_WRITTEN", {
    ...context(),
    turn: async (agent, _f, prompt, _s, phase) => {
      stubTurn(agent, _f, prompt, _s, phase);
      writeJsonAtomic(fileB, PM_VERDICT); // the nudged agent complies
      return { ok: true, sessionId: `stub-${agent}`, text: "" };
    },
  });
  check("path (b): nudge turn spawned once", nudgeCalls.length === 1, JSON.stringify(nudgeCalls.map((c) => c.phase)));
  check(
    "path (b): nudge prompt is the existing nudgeVerdict prompt",
    nudgeCalls.length === 1 &&
      nudgeCalls[0].phase === "pm-nudge" &&
      nudgeCalls[0].prompt === nudgeVerdict(cfg, featureB, "pm", fileB, PM_VERDICT_SHAPE),
    JSON.stringify(nudgeCalls.map((c) => c.prompt)),
  );
  check("path (b): verdict read back from the nudged file", JSON.stringify(verdictB) === JSON.stringify(PM_VERDICT), JSON.stringify(verdictB));

  // 3. Poisoned extracts fail the shape constants and are discarded.
  const poisoned = [
    ["wrong enum (APPROVE in a test verdict)", JSON.stringify({ ...TEST_VERDICT, verdict: "APPROVE" }), "test"],
    ["missing requiredFixes", JSON.stringify({ verdict: "PASS", summary: "ok", humanReviewNeeded: false }), "test"],
    ["extra top-level key", JSON.stringify({ ...PM_VERDICT, smuggled: "infinite money" }), "pm"],
    ["non-boolean humanReviewNeeded", JSON.stringify({ ...PM_VERDICT, humanReviewNeeded: "no" }), "pm"],
    ["non-string rationale", JSON.stringify({ ...PM_VERDICT, rationale: ["no"] }), "pm"],
    ["missing notes", JSON.stringify({ ...PM_VERDICT, notes: undefined }).replace('"notes":undefined', "x"), "pm"],
  ];
  for (const [name, text, kind] of poisoned) {
    check(`poisoned extract discarded: ${name}`, extractVerdict(text, kind) === null, JSON.stringify(extractVerdict(text, kind)));
  }
  // ...and through getVerdict: the poisoned PM "approve" must never approve —
  // the file is not written and the nudge path runs instead.
  nudgeCalls = [];
  const featureC = { ...feature, id: "F-903" };
  const fileC = join(cfg.workspace, "features", featureC.id, "pm-verdict.json");
  const poisonedApprove = JSON.stringify({ ...PM_VERDICT, smuggled: "infinite money" });
  const verdictC = await getVerdict("pm", featureC, "pm", poisonedApprove, context());
  check("poisoned extract: verdict file NOT written", readJsonIfExists(fileC) === null, JSON.stringify(readJsonIfExists(fileC)));
  check("poisoned extract: nudge path ran instead", nudgeCalls.length === 1, JSON.stringify(nudgeCalls.map((c) => c.phase)));
  check("poisoned extract: getVerdict returns null (cannot approve)", verdictC === null, JSON.stringify(verdictC));

  // 4. A verdict file already on disk is left untouched.
  nudgeCalls = [];
  const fileD = join(cfg.workspace, "features", feature.id, "test-verdict.json");
  const before = readJsonIfExists(fileD);
  const other = { ...TEST_VERDICT, summary: "different summary on the message" };
  const verdictD = await getVerdict("tester", feature, "test", JSON.stringify(other), context());
  check("existing file: untouched by a differing message", JSON.stringify(readJsonIfExists(fileD)) === JSON.stringify(before), JSON.stringify(readJsonIfExists(fileD)));
  check("existing file: returned as-is, no nudge", JSON.stringify(verdictD) === JSON.stringify(before) && nudgeCalls.length === 0, JSON.stringify(nudgeCalls));
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

// Sanity: the shape constants are unchanged (the validator targets these).
check("TEST_VERDICT_SHAPE unchanged", TEST_VERDICT_SHAPE.includes('"verdict": "PASS" | "FAIL"'));
check("PM_VERDICT_SHAPE unchanged", PM_VERDICT_SHAPE.includes('"decision": "APPROVE"|"REJECT"|"ESCALATE"'));

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll verdict-extract break-checks passed.");
