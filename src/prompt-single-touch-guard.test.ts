import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-043 verification guard (PROP-19 residual + PROP-28): the prompt templates
// paid two token debts in ONE prompts.mjs touch, and the value of that wording
// rests on invariants in devteam/scripts/lib/prompts.mjs pinned here so drift
// fails loudly:
//
//   * the pre-commit gates are instructed as ONE aggregate invocation
//     (cmd /c "pnpm gates") everywhere the five gates are mentioned for
//     running — no role prompt spells the five gates out as separate
//     invocations; the only surviving per-gate spelling is hard rule 4's
//     never-commit-secrets policy, which instructs no gate run (F-043 AC 1);
//   * the F-031 cache-citation rule ends with the compact-verdict-line
//     requirement (gate names + result + treeHead), never a re-paste of
//     full per-gate output (F-043 deliverable 2);
//   * the PROP-28 pre-flight capability-probe rule (≤1 turn, recorded before
//     implementing) appears in the builder AND tester prompts only
//     (F-043 AC 2);
//   * the PROP-28 amendment-citation rule (check the AGENTS.md amendment
//     record for the F-034/F-036/F-037 mechanism substitutions before
//     re-deriving) appears in the builder AND tester prompts only
//     (F-043 AC 3);
//   * rework/rerun prompts delegate to the base prompts, so rework and
//     re-test turns inherit all of the above.
//
// All assertions are on file text (cwd = the package root, as in
// gate-cache-guard.test.ts). No image or PDF file is read (text-only
// working agreement).

const read = (relativePath: string): string => readFileSync(relativePath, "utf8");

const PROMPTS = read("devteam/scripts/lib/prompts.mjs");

const AGGREGATE = 'cmd /c "pnpm gates"';

function promptSection(startMarker: string, endMarker: string): string {
  const start = PROMPTS.indexOf(startMarker);
  const end = PROMPTS.indexOf(endMarker);
  expect(start, `prompt section marker ${startMarker} not found`).toBeGreaterThanOrEqual(0);
  expect(end, `prompt section marker ${endMarker} not found`).toBeGreaterThan(start);
  return PROMPTS.slice(start, end);
}

const PATHS_SECTION = promptSection("export function pathsBlock", "export function plannerPrompt");
const BUILDER_SECTION = promptSection(
  "export function builderPrompt",
  "export function builderReworkPrompt",
);
const TESTER_SECTION = promptSection(
  "export function testerPrompt",
  "export function testerRerunPrompt",
);
const PM_SECTION = promptSection("export function pmPrompt", "export function nudgeVerdict");

// The five per-gate spellings the F-043 spec retired (AC 1's grep pattern).
const SEPARATE_GATE_SPELLINGS =
  /pnpm lint|pnpm typecheck|pnpm smoke|pnpm secret-scan|Run all gates:|until they pass \(/g;

describe("single-invocation gates in prompt templates (F-043 AC 1, PROP-19 residual)", () => {
  it("no role prompt spells the five gates as separate invocations — the only surviving per-gate match is the secrets policy", () => {
    const matches = PROMPTS.match(SEPARATE_GATE_SPELLINGS) ?? [];
    expect(matches).toEqual(["pnpm secret-scan"]);
    // That surviving match is hard rule 4 (never commit secrets) — a policy
    // statement, not a gate-run instruction, deliberately left untouched.
    expect(PROMPTS).toMatch(
      /4\. Never write or commit API keys\/secrets\. pnpm secret-scan must always pass\./,
    );
  });

  it("the aggregate cmd /c \"pnpm gates\" instruction is present wherever the gates are run", () => {
    for (const [name, section] of [
      ["pathsBlock", PATHS_SECTION],
      ["builderPrompt", BUILDER_SECTION],
      ["testerPrompt", TESTER_SECTION],
      ["pmPrompt", PM_SECTION],
    ] as const) {
      expect(section, `${name} must instruct the one-invocation aggregate`).toContain(AGGREGATE);
    }
    // The five gate names stay spelled out (once, parenthetically) where the
    // instruction tells an agent what the aggregate covers.
    for (const [name, section] of [
      ["pathsBlock", PATHS_SECTION],
      ["builderPrompt", BUILDER_SECTION],
      ["testerPrompt", TESTER_SECTION],
    ] as const) {
      expect(section, `${name} must name the five gates`).toMatch(
        /lint, typecheck, test, secret-scan, smoke/,
      );
    }
  });

  it("the retired separate-invocation phrasings are gone from the builder and tester steps", () => {
    expect(BUILDER_SECTION).not.toContain("until they pass");
    expect(BUILDER_SECTION).not.toContain("re-running the five gates");
    expect(TESTER_SECTION).not.toContain("Run all gates: lint, typecheck");
  });

  it("rework/rerun prompts delegate, so rework and re-test inherit the aggregate rule", () => {
    const rework = promptSection(
      "export function builderReworkPrompt",
      "export function testerPrompt",
    );
    const rerun = promptSection("export function testerRerunPrompt", "export function pmPrompt");
    expect(rework).toMatch(/return builderPrompt\(/);
    expect(rerun).toMatch(/return testerPrompt\(/);
  });
});

describe("compact cache citation (F-043 deliverable 2, PROP-19 residual)", () => {
  it("the F-031 citation rule carries the one-compact-verdict-line requirement in builder and PM prompts", () => {
    const compact =
      "A cache citation is ONE compact verdict line (gate names + result + treeHead), never a re-paste of full per-gate output.";
    for (const [name, section] of [
      ["builderPrompt", BUILDER_SECTION],
      ["pmPrompt", PM_SECTION],
    ] as const) {
      expect(section, `${name} must carry the compact-citation rule`).toContain(compact);
      expect(section, `${name} must keep the gates-last.json citation rule`).toContain(
        "gates-last.json",
      );
    }
    // Exactly the two citation-rule sites — the new sentence did not add a
    // third gates-last.json spelling (also pinned by gate-cache-guard.test.ts).
    expect(PROMPTS.match(/gates-last\.json/g) ?? []).toHaveLength(2);
  });
});

describe("pre-flight capability-probe rule (F-043 AC 2, PROP-28 item 1)", () => {
  it("appears in the builder prompt with the ≤1-turn bound and record-before-implementing", () => {
    expect(BUILDER_SECTION).toContain("Pre-flight capability probe (PROP-28)");
    expect(BUILDER_SECTION).toContain(
      "the FIRST turn of the build phase runs a ≤1-turn capability probe",
    );
    expect(BUILDER_SECTION).toMatch(
      /records the result in build-report\.md BEFORE implementing/,
    );
    expect(BUILDER_SECTION).toContain("The probe is bounded: one turn by rule");
    expect(BUILDER_SECTION).toContain(
      "a scratch E2E scenario or harness API check that proves or refutes the pinned mechanism",
    );
  });

  it("appears in the tester prompt with the ≤1-turn bound and record-before-implementing", () => {
    expect(TESTER_SECTION).toContain("Pre-flight capability probe (PROP-28)");
    expect(TESTER_SECTION).toContain(
      "the FIRST turn of the test phase runs a ≤1-turn capability probe",
    );
    expect(TESTER_SECTION).toMatch(
      /records the result in test-report\.md BEFORE implementing your scenarios/,
    );
    expect(TESTER_SECTION).toContain("The probe is bounded: one turn by rule");
  });

  it("the probe rule exists in exactly the builder and tester prompts — no leak into paths/planner/PM", () => {
    expect(PROMPTS.match(/Pre-flight capability probe \(PROP-28\)/g) ?? []).toHaveLength(2);
    expect(PATHS_SECTION).not.toContain("Pre-flight capability probe");
    expect(PM_SECTION).not.toContain("Pre-flight capability probe");
  });
});

describe("amendment-citation rule for mechanism-pinned ACs (F-043 AC 3, PROP-28 item 2)", () => {
  it("names the AGENTS.md amendment record and the three prior substitutions in the builder prompt", () => {
    expect(BUILDER_SECTION).toContain("Mechanism-pinned ACs — amendments first (PROP-28)");
    expect(BUILDER_SECTION).toContain(
      "check the AGENTS.md amendment record for prior mechanism substitutions",
    );
    expect(BUILDER_SECTION).toContain(
      "F-034 dead-origin rule, F-036 setOffline scoping, F-037 window-event double-flush",
    );
    expect(BUILDER_SECTION).toContain(
      "cite the applicable entries in your build report instead of re-deriving them",
    );
  });

  it("names the AGENTS.md amendment record and the three prior substitutions in the tester prompt", () => {
    expect(TESTER_SECTION).toContain("Mechanism-pinned ACs — amendments first (PROP-28)");
    expect(TESTER_SECTION).toContain(
      "check the AGENTS.md amendment record for prior mechanism substitutions",
    );
    expect(TESTER_SECTION).toContain(
      "F-034 dead-origin rule, F-036 setOffline scoping, F-037 window-event double-flush",
    );
    expect(TESTER_SECTION).toContain(
      "cite the applicable entries in your test report instead of re-deriving them",
    );
  });

  it("the amendment rule exists in exactly the builder and tester prompts — no leak into paths/planner/PM", () => {
    expect(PROMPTS.match(/Mechanism-pinned ACs — amendments first \(PROP-28\)/g) ?? []).toHaveLength(
      2,
    );
    expect(PATHS_SECTION).not.toContain("Mechanism-pinned ACs");
    expect(PM_SECTION).not.toContain("Mechanism-pinned ACs");
  });
});
