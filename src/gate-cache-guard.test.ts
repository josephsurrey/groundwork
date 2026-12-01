import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-031 verification guard (PROP-3): the gate-result cache must only be
// citable for the exact same clean tree that passed. The safety of that rule
// rests on a handful of invariants in two files outside src/, pinned here so
// drift fails loudly:
//
//   * scripts/gate-all.mjs must write devteam/workspace/gates-last.json ONLY
//     after a fully passing run (a failure path that kept running to the
//     cache write, or wrote non-atomically, could publish a cache a later
//     stage cites for a tree that never passed all five gates);
//   * the cache payload must carry exactly the keys the citation rule matches
//     on (treeHead / dirty / gates / at, per-gate exit / dur_s / out_bytes);
//   * the workspace must resolve via the shared config (GV_DEVTEAM_CONFIG
//     honored, sibling-workspace fallback) so the cache lands where the
//     prompt templates point;
//   * the citation rule must exist in the builder AND PM prompts with all
//     three preconditions (treeHead equality, dirty flag false, porcelain
//     empty) — and must NOT appear in the tester prompt, whose final
//     full-suite run rule (F-005 regression) stays byte-intact.
//
// All assertions are on file text (cwd = the package root, as in
// environment-config.test.ts). No image or PDF file is read (text-only
// working agreement).

const read = (relativePath: string): string => readFileSync(relativePath, "utf8");

const GATE_ALL = read("scripts/gate-all.mjs");
const PROMPTS = read("devteam/scripts/lib/prompts.mjs");

function promptSection(startMarker: string, endMarker: string): string {
  const start = PROMPTS.indexOf(startMarker);
  const end = PROMPTS.indexOf(endMarker);
  expect(start, `prompt section marker ${startMarker} not found`).toBeGreaterThanOrEqual(0);
  expect(end, `prompt section marker ${endMarker} not found`).toBeGreaterThan(start);
  return PROMPTS.slice(start, end);
}

const TESTER_SECTION = promptSection(
  "export function testerPrompt",
  "export function testerRerunPrompt",
);

const CITATION_PRECONDITIONS = [
  "treeHead equals the current git rev-parse HEAD",
  "dirty flag is false",
  "git status --porcelain prints nothing",
];

describe("gate-result cache invariants (F-031, PROP-3)", () => {
  it("gate-all.mjs runs exactly the five working-agreement gates in the documented order", () => {
    const gates = GATE_ALL.match(/const GATES = \[(.*?)\]/s);
    expect(gates, "GATES list must stay a literal array").not.toBeNull();
    expect(gates?.[1].split(",").map((g) => g.trim().replaceAll('"', ""))).toEqual([
      "lint",
      "typecheck",
      "test",
      "secret-scan",
      "smoke",
    ]);
  });

  it("a failing gate exits BEFORE any cache write — a failed run can never publish gates-last.json", () => {
    const failureBranch = GATE_ALL.match(/if \(code !== 0\) \{[^]*?process\.exit\(1\);/s);
    expect(failureBranch, "the gate-failure branch must end in process.exit(1)").not.toBeNull();
    expect(failureBranch?.[0]).not.toContain("writeGateCache");
    // Exactly one call site, and it is the file's final statement (after the
    // loop — only reachable when every gate passed).
    expect(GATE_ALL.match(/writeGateCache\(/g)).toHaveLength(2); // definition + call
    expect(GATE_ALL.trimEnd().endsWith("writeGateCache(results);")).toBe(true);
  });

  it("the cache payload carries exactly the spec'd keys, per gate and top level", () => {
    expect(GATE_ALL).toMatch(/treeHead,/);
    expect(GATE_ALL).toMatch(/dirty,/);
    expect(GATE_ALL).toMatch(/gates: Object\.fromEntries\(/);
    expect(GATE_ALL).toMatch(/at: new Date\(\)\.toISOString\(\)/);
    // Per-gate entries: { exit, dur_s, out_bytes } (the keys the reports and
    // any later tooling read).
    expect(GATE_ALL).toMatch(/\{ exit: r\.code, dur_s: Number\(r\.seconds\), out_bytes: r\.bytes \}/);
  });

  it("the cache write is atomic (temp + rename): the final path is never written directly", () => {
    expect(GATE_ALL).toMatch(/writeFileSync\(tmp, /);
    expect(GATE_ALL).toMatch(/renameSync\(tmp, file\)/);
    expect(GATE_ALL).not.toMatch(/writeFileSync\(file\b/);
  });

  it("workspace resolution honors GV_DEVTEAM_CONFIG with the sibling-workspace fallback", () => {
    expect(GATE_ALL).toContain("GV_DEVTEAM_CONFIG");
    expect(GATE_ALL).toContain('join(TREE_ROOT, "..", "workspace")');
    // Git evidence is captured in the worktree root at write time (gitOut
    // wraps spawnSync with cwd: TREE_ROOT).
    expect(GATE_ALL).toMatch(/const result = spawnSync\("git", args, \{ cwd: TREE_ROOT/);
    expect(GATE_ALL).toContain('gitOut(["rev-parse", "HEAD"])');
    expect(GATE_ALL).toContain('gitOut(["status", "--porcelain"])');
  });

  it("the citation rule appears in the builder AND PM prompts with all three preconditions — and nowhere else", () => {
    const occurrences = PROMPTS.match(/gates-last\.json/g) ?? [];
    expect(occurrences).toHaveLength(2); // builderPrompt + pmPrompt only
    const builder = promptSection(
      "export function builderPrompt",
      "export function builderReworkPrompt",
    );
    const pm = promptSection("export function pmPrompt", "export function nudgeVerdict");
    for (const section of [builder, pm]) {
      expect(section).toContain("gates-last.json");
      for (const precondition of CITATION_PRECONDITIONS) {
        expect(section).toContain(precondition);
      }
    }
    // builderReworkPrompt delegates to builderPrompt, so rework inherits the rule.
    const rework = promptSection(
      "export function builderReworkPrompt",
      "export function testerPrompt",
    );
    expect(rework).toMatch(/return builderPrompt\(/);
  });

  it("the tester prompt contains NO cache citation and keeps the final-full-suite-run rule intact", () => {
    expect(TESTER_SECTION).not.toContain("gates-last");
    expect(TESTER_SECTION).toContain("FINAL full-suite run must come AFTER your last code or scenario edit");
    expect(TESTER_SECTION).toContain("treat a scenario as failing unless the re-run passes");
  });
});
