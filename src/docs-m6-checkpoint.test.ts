// M6 stage checkpoint doc guards (F-067, gv-tester).
//
// F-067 re-stamped AGENTS.md's Current state to the M6-complete record,
// transcribed the 2026-12-05 M6 stage-review entry into the design doc's
// amendment record, pruned superseded amendment entries to one-line pointers
// (PROP-52), and fixed m6.md's stale E2E scenario list. The builder's own
// guard work (src/docs.test.ts) moved the Current-state pins; THIS file pins
// what those updates do not cover:
//   1. the design doc's 2026-12-05 M6 stage-review entry with all four
//      F-066-mandated transcriptions (F-067 AC 1's design-doc half);
//   2. m6.md's staleness fix — no "queued"/"planned" wording, all nine M6
//      E2E scenarios listed (the F-065 gap: schedule-idempotent-regen), and
//      the human-must-check section intact (F-067 AC 4);
//   3. PROP-52 prune survival — every active ratification and open review
//      flag the prune claimed to keep is still present, and the F-063
//      horizon flag carries its RATIFIED suffix (F-067 AC 3).
// All assertions are on file text — no image or PDF file is read by these
// tests (text-only working agreement). Runs in node (no jsdom pragma): the
// F-029 environment classification is unaffected.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Repo root, as a file URL (ends with "/"), derived from this file's location. */
const repoRoot = new URL("../", import.meta.url);

const read = (relativePath: string): string =>
  readFileSync(new URL(relativePath, repoRoot), "utf8");

describe("M6 stage checkpoint doc guards (F-067, tester)", () => {
  it("design doc amendment record carries the dated 2026-12-05 M6 stage-review entry with all four F-066-mandated transcriptions and the residual-race line (AC 1)", () => {
    const design = read("docs/superpowers/specs/2026-11-29-groundwork-design.md");
    // The entry is dated and sourced to the F-066 pm-verdict.
    expect(design).toMatch(
      /2026-12-05\s+—\s+\(F-066,\s+M6\s+stage\s+review\)\s+M6\s+stage\s+checkpoint:/,
    );
    expect(design).toMatch(/stage\s+review\s+PASSED\s+—\s+`nextStageOk:\s*true`/);
    // Transcription (1): the schedule-field model is planner-proposed.
    expect(design).toMatch(
      /schedule-field\s+model\s+is\s+planner-proposed\s+\(F-062,\s+test-pinned\s+as\s+shipped\)/,
    );
    // Transcription (2): the 4-week ahead-horizon default is RATIFIED.
    expect(design).toMatch(
      /4-week\s+ahead-horizon\s+default\s+is\s+RATIFIED\s+\(resolves\s+F-063's\s+SCHEDULED\s+flag;\s+surfaced\s+in\s+the\s+DOM,\s+boundary-tested\)/,
    );
    // Transcription (3): PM self-approval allowed but audited.
    expect(design).toMatch(
      /PM\s+self-approval\s+of\s+member\s+proposals\s+is\s+allowed\s+but\s+audited\s+\(F-064\s+conservative\s+default,\s+stub-pinned\)/,
    );
    // Transcription (4): generation idempotence strictly on (scheduleId, runId).
    expect(design).toMatch(
      /generation\s+idempotence\s+keys\s+strictly\s+on\s+`\(scheduleId,\s*runId\)`\s+on\s+both\s+adapters/,
    );
    expect(design).toMatch(/omitting\s+`runId`\s+would\s+re-create\s+occurrences/);
    expect(design).toMatch(
      /unreachable\s+from\s+the\s+shipped\s+UI\s+\(`auto-<schedule\.id>`\s+always\s+passed\)/,
    );
    expect(design).toMatch(/recorded\s+for\s+M7\/M8\s+implementers/);
    // The residual concurrent-decider race stays a known stage-review item,
    // with the seam-refuses-not-overwrites (no data loss) framing.
    expect(design).toMatch(
      /concurrent-decider\s+race\s+remains\s+the\s+known\s+M6\s+stage-review\s+item/,
    );
    expect(design).toMatch(/refuses\s+rather\s+than\s+overwrites\s+—\s+no\s+data\s+loss/);
    expect(design).toMatch(/Source:\s+features\/F-066\/pm-verdict\.json/);
  });

  it("m6.md carries no queued/planned staleness, lists all nine M6 E2E scenarios, and keeps its human-must-check section (AC 4)", () => {
    const guide = read("docs/testing/m6.md");
    // No stale queue/planned wording for the merged M6 features — the
    // F-067 grep's own oracle, pinned so it cannot silently regress.
    expect(guide).not.toMatch(/\b(queued|planned)\b/i);
    // All nine M6 E2E scenarios are listed, including the F-065 gap the
    // F-067 doc pass closed (schedule-idempotent-regen).
    for (const scenario of [
      "schedule-pm-create-generate",
      "schedule-proposal-approve",
      "schedule-proposal-reject",
      "schedule-role-gating",
      "schedule-season-window",
      "schedule-idempotent-regen",
      "schedule-offline-refusal",
      "schedules-pm-gating",
      "schedules-proposals-flow",
    ]) {
      expect(guide, scenario).toContain(`\`${scenario}\``);
    }
    // The human-must-check section survives intact (three field items +
    // the routine-not-a-blocker framing).
    expect(guide).toContain("## Human must-check");
    expect(guide).toContain("The ahead view on a real phone");
    expect(guide).toContain("The proposal flow on a real phone");
    expect(guide).toContain("Offline refusal in the field");
    expect(guide).toMatch(/routine,\s*not a blocker/);
  });

  it("PROP-52 prune survival: every active ratification and open review flag F-067 claimed to keep is still present, and the F-063 horizon flag is RATIFIED (AC 3)", () => {
    const agents = read("AGENTS.md");
    // Active ratifications kept intact by the prune.
    expect(agents).toMatch(/F-032:\s*`usage\.jsonl` never existed/);
    expect(agents).toMatch(/F-037\s+\(deliverable 1c\)\s+double-flush trigger mechanism/);
    expect(agents).toMatch(/offline-double-flush\.mjs/);
    expect(agents).toMatch(/F-041\s+\(deliverable 3\):\s*max-lines disable is the file-level/);
    expect(agents).toMatch(/F-045\s+\(M5 zones seam\)\s+gv-pm ratifications:/);
    expect(agents).toMatch(/NO delete policy/);
    expect(agents).toMatch(/retired zones stay editable/);
    expect(agents).toMatch(/F-051\s+\(PROP-29\)\s+gv-pm ratifications:/);
    expect(agents).toMatch(/F-052\s+\(PROP-30\)\s+gv-pm ratifications:/);
    expect(agents).toMatch(/F-050\s+M5 stage-review record:\s*stage PASSED/);
    expect(agents).toMatch(/PROP-17\s+\(team-side\):\s*the ROOT-checkout AGENTS\.md is an unmaintained stale copy/);
    // The F-062 quartet.
    expect(agents).toMatch(/F-062\s+\(split-guard drift\):/);
    expect(agents).toMatch(/F-062\s+\(barrel path\):/);
    expect(agents).toMatch(/F-062\s+\(stub offline gating\):/);
    expect(agents).toMatch(/F-062\s+\(retired schedules refuse generation\):/);
    // The F-063 keeps — including the horizon flag resolved in place with
    // its RATIFIED suffix (the F-046 in-place-suffix precedent).
    expect(agents).toMatch(/F-063\s+\(run id\):\s*deterministic `auto-<scheduleId>`/);
    expect(agents).toMatch(/F-063\s+\(retired visibility\):/);
    expect(agents).toMatch(/F-063\s+\(ahead view\):/);
    expect(agents).toMatch(
      /F-063\s+\(horizon default\)[^]*?RATIFIED 2026-12-05\s+—\s+see F-066/,
    );
    // Every open "Flagged for gv-pm review" record survives.
    expect(agents).toMatch(/F-053\s+\(AC 7\):[^]*?Flagged for gv-pm review/);
    expect(agents).toMatch(/F-054\s+\(AC 4\):[^]*?Flagged for gv-pm review/);
    expect(agents).toMatch(/F-054\s+\(tester\):[^]*?Flagged for gv-pm review/);
    expect(agents).toMatch(/F-054\s+rework:[^]*?istanbul 3\.2\.7/);
    expect(agents).toMatch(/F-054\s+rework:[^]*?Flagged for gv-pm review/);
    expect(agents).toMatch(/F-063\s+\(rework\):[^]*?Flagged for gv-pm review/);
    expect(agents).toMatch(/F-064\s+\(rework\):[^]*?concurrent-decider race/);
    expect(agents).toMatch(/F-064\s+\(rework\):[^]*?Flagged for gv-pm review/);
    // The F-067 checkpoint entry itself, dated and pointed.
    expect(agents).toMatch(/2026-12-06\s+—\s+F-067\s+\(M6 stage checkpoint\):/);
    expect(agents).toMatch(/PROP-52 prune executed/);
    expect(agents).toMatch(/→ features\/F-067\/build-report\.md/);
  });
});
