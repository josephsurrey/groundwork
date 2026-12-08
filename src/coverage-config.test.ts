import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCLI } from "vitest/node";

// F-015 verification guards: the coverage tooling's cross-checkable claims,
// pinned as permanent checks (the same pattern as the F-005 doc guards and
// the F-013 gates contract). The baseline doc and the vite.config.ts
// coverage block must agree — spec acceptance criterion 2 is explicitly
// cross-checkable ("doc number == config number") — the coverage script and
// devDependency must exist, the config must keep its measured-floor shape,
// vitest must stay version-matched with @vitest/coverage-istanbul, and the
// baseline doc must carry the dated note and the honest-interpretation
// notes the spec requires. If any of these drift, the suite fails instead
// of the baseline silently rotting.
//
// All assertions are on file text (config, docs, lockfile) — no image or
// PDF file is read by these tests (text-only working agreement). The
// threshold BEHAVIOUR (coverage exits non-zero below the floor) is verified
// by hand in the F-015 build and test reports — it deliberately does NOT
// run `pnpm coverage` here, because coverage stays out of the five-gate
// set (spec AC4) and a coverage run inside `pnpm test` would re-run the
// whole suite on every test gate.

const repoRoot = new URL("../", import.meta.url);

const read = (relativePath: string): string =>
  readFileSync(new URL(relativePath, repoRoot), "utf8");

/** The threshold value from vite.config.ts (e.g. "95" for 95% lines). */
function configThresholdLines(): number {
  const config = read("vite.config.ts");
  const match = config.match(/thresholds:\s*\{[\s\S]*?lines:\s*(\d+)/);
  if (!match) throw new Error("vite.config.ts no longer declares thresholds.lines");
  return Number(match[1]);
}

/** The threshold value the baseline doc records as the chosen floor. */
function docThresholdLines(): number {
  const doc = read("docs/coverage-baseline.md");
  const match = doc.match(/set to \*\*(\d+)\*\*/);
  if (!match) throw new Error("coverage-baseline.md no longer records the chosen threshold");
  return Number(match[1]);
}

// The semantic pin (F-073, PROP-56): F-054's exact-text pin
// (`toBe("vitest run --coverage --maxWorkers=1")`) moved with the script
// once already (the F-054 rework), and any benign flag addition or reorder
// would force another pin move. The invariant is what the script RUNS, so
// the properties are verified through vitest's own CLI parser (the F-054
// mechanism): coverage ON and a serial run (--maxWorkers=1, F-054 —
// parallel coverage runs flake on this machine, F-045). The istanbul
// provider is pinned by the devDependency pin plus the config's provider
// pin below. A typo'd or ignored flag now fails here instead of passing a
// string comparison while re-arming the F-045 flake.
// vitest's CLI parser normalizes `--coverage` to `{ enabled: true }` (a
// boolean `true` also accepted on older parses), so the coverage property is
// read through both shapes.
function coverageEnabled(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "object" && value !== null) {
    return (value as { enabled?: unknown }).enabled === true;
  }
  return false;
}

function coverageScriptViolations(script: string): string[] {
  const violations: string[] = [];
  const parsed = parseCLI(script);
  if (!coverageEnabled(parsed.options.coverage)) {
    violations.push(
      "the coverage script must enable --coverage (it measures the suite)",
    );
  }
  if (parsed.options.maxWorkers !== 1) {
    violations.push(
      "the coverage script must run serially (--maxWorkers=1; parallel " +
        "coverage runs flake on this machine, F-045/F-054)",
    );
  }
  return violations;
}

/** The measured overall lines % the baseline doc records (e.g. "95.79"). */
function docMeasuredLines(): number {
  const doc = read("docs/coverage-baseline.md");
  const match = doc.match(/\*\*Overall: (\d+(?:\.\d+)?)% lines\*\*/);
  if (!match) throw new Error("coverage-baseline.md no longer records the measured overall lines");
  return Number(match[1]);
}

describe("coverage tooling script and dependency (F-015 deliverable 1)", () => {
  it("package.json has the coverage script and the @vitest/coverage-istanbul devDependency", () => {
    const raw = read("package.json");
    const pkg = JSON.parse(raw) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts.coverage).toBeDefined();
    expect(pkg.devDependencies["@vitest/coverage-istanbul"]).toBeDefined();
  });

  it("the coverage script runs the suite over coverage, serially — assert the properties, not the string (F-073, PROP-56)", () => {
    // See coverageScriptViolations above for the invariant the F-054
    // exact-text pin approximated.
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(coverageScriptViolations(pkg.scripts.coverage)).toEqual([]);
  });

  it("fixture (AC 2): a benign flag reorder passes the semantic pin untouched", () => {
    expect(coverageScriptViolations("vitest run --maxWorkers=1 --coverage")).toEqual([]);
  });

  it("mutation: dropping the serial pin fails (the F-045 parallel flake would re-arm)", () => {
    const violations = coverageScriptViolations("vitest run --coverage");
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/serially/);
  });

  it("mutation: a raised maxWorkers fails", () => {
    const violations = coverageScriptViolations("vitest run --coverage --maxWorkers=4");
    expect(violations.some((v) => v.includes("serially"))).toBe(true);
  });

  it("mutation: dropping --coverage fails (the script no longer measures the suite)", () => {
    const violations = coverageScriptViolations("vitest run --maxWorkers=1");
    expect(violations.some((v) => v.includes("--coverage"))).toBe(true);
  });

  // F-073 tester boundaries: the semantic pin must tolerate benign script
  // evolution and flag-spelling variants vitest's own parser accepts
  // (live-probed on vitest 3.2.7: `--maxWorkers 1` and `--maxWorkers=1`
  // both parse to 1; extra flags ride along). The invariant is the two
  // properties, never the flag list — the churn PROP-56 removes.
  it("boundary: extra benign flags and either maxWorkers spelling pass the semantic pin", () => {
    expect(
      coverageScriptViolations("vitest run --coverage --maxWorkers=1 --reporter=dot"),
    ).toEqual([]);
    expect(coverageScriptViolations("vitest run --coverage --maxWorkers 1")).toEqual([]);
  });

  it("the lockfile resolves vitest and @vitest/coverage-istanbul to the SAME version (matched, no mixed-versions warning)", () => {
    const lock = read("pnpm-lock.yaml");
    const vitest = lock.match(/^  vitest@(\d+\.\d+\.\d+):/m);
    const coverageIstanbul = lock.match(
      /^  '@vitest\/coverage-istanbul@(\d+\.\d+\.\d+)':/m,
    );
    expect(vitest, "lockfile vitest package entry").not.toBeNull();
    expect(coverageIstanbul, "lockfile @vitest/coverage-istanbul package entry").not.toBeNull();
    expect(coverageIstanbul![1]).toBe(vitest![1]);
  });
});

describe("coverage config shape (F-015 deliverable 2)", () => {
  it("vite.config.ts uses the istanbul provider with text + html + json-summary reporters", () => {
    const config = read("vite.config.ts");
    expect(config).toMatch(/provider:\s*"istanbul"/);
    // json-summary (F-071, PROP-49) feeds the persisted per-commit artifact.
    expect(config).toMatch(/reporter:\s*\[\s*"text",\s*"html",\s*"json-summary"\s*\]/);
  });

  it("the coverage run persists a commit-keyed artifact via the coverage-artifact globalSetup hook (F-071, PROP-49)", () => {
    // The hook is wired in vite.config.ts and its writer lives in
    // devteam/scripts — both pinned here so the persistence the PROP-49
    // disposition turns rely on cannot be silently unwired.
    const config = read("vite.config.ts");
    expect(config).toMatch(
      /globalSetup:\s*\[\s*"devteam\/scripts\/coverage-artifact\.mjs"\s*\]/,
    );
    expect(existsSync(new URL("devteam/scripts/coverage-artifact.mjs", repoRoot))).toBe(true);
    expect(existsSync(new URL("devteam/scripts/lib/coverage-artifact.mjs", repoRoot))).toBe(true);
  });

  it("include is scoped to src/** and excludes test files and declaration-only files", () => {
    const config = read("vite.config.ts");
    expect(config).toMatch(/include:\s*\[\s*"src\/\*\*"\s*\]/);
    expect(config).toMatch(/"src\/\*\*\/\*\.test\.\*"/);
    expect(config).toMatch(/"src\/vite-env\.d\.ts"/);
    expect(config).toMatch(/"src\/node-builtins\.d\.ts"/);
  });

  it("reports to a gitignored directory so the v8 HTML reporter's PNG assets never enter the repo tree", () => {
    const config = read("vite.config.ts");
    // The istanbul HTML reporter always emits favicon.png /
    // sort-arrow-sprite.png next to the report; reportsDirectory must live
    // under node_modules/
    // (gitignored, and skipped by the F-005 text-only repo guard's walk) so
    // the generated assets never land in the scanned repo tree or in git.
    expect(config).toMatch(/reportsDirectory:\s*"node_modules\/\.coverage"/);
  });
});

describe("coverage baseline doc and threshold (F-015 deliverables 3–5, AC2)", () => {
  it("the baseline doc exists, dated, with the measured run recorded", () => {
    const doc = read("docs/coverage-baseline.md");
    expect(doc).toContain("# Coverage baseline (F-015, 2026-11-30)");
    expect(doc).toMatch(/\*\*Overall: \d+(?:\.\d+)?% lines\*\*/);
    expect(doc).toMatch(/### Per-file table/);
    // The per-file table names the weakest file (evidence for the later,
    // evidence-driven deletion-pass decision; spec out-of-scope item).
    expect(doc).toMatch(/src\/photo\.ts/);
  });

  it("doc number == config number: the doc's recorded floor equals thresholds.lines (AC2)", () => {
    expect(docThresholdLines()).toBe(configThresholdLines());
  });

  it("the floor never exceeds the measured number (measured, never aspirational)", () => {
    expect(docThresholdLines()).toBeLessThanOrEqual(docMeasuredLines());
  });

  it("the doc states coverage stays OUT of the five gates and E2E (AC4)", () => {
    const doc = read("docs/coverage-baseline.md");
    expect(doc).toMatch(/NOT part of the five dev-team gates/);
    expect(doc).toMatch(/not part of E2E/);
  });

  it("the doc carries the skipped live-path interpretation note (F-006 amendment (c)) so the number is read honestly (deliverable 5)", () => {
    const doc = read("docs/coverage-baseline.md");
    expect(doc).toMatch(/Skipped live-path tests/);
    expect(doc).toMatch(/F-006/);
    // supabase/functions/ is out of scope for coverage targets (spec
    // out-of-scope list) and the doc says so.
    expect(doc).toMatch(/supabase\/functions\/.*out of scope|out of scope[\s\S]*supabase\/functions\//);
  });

  it("the doc records the HTML report path", () => {
    const doc = read("docs/coverage-baseline.md");
    expect(doc).toMatch(/node_modules\/\.coverage\//);
  });

  it("the re-baseline doc's floors match the config thresholds and provider (F-054 rework)", () => {
    // The v8→istanbul rework re-based the breached floors by measurement
    // (flagged, dated amendment). The F-015 "doc number == config number"
    // pattern must survive the re-baseline: the doc's re-based floor numbers
    // and the config's thresholds must agree, and both must name istanbul.
    const doc = read("docs/coverage-baseline.md");
    const config = read("vite.config.ts");
    const docLines = doc.match(/global lines \d+ → (\d+)/);
    const docBranches = doc.match(/global branches \d+ → (\d+)/);
    const docSrc = doc.match(/`src\/\*\*` lines\s+\d+\s*→\s*(\d+)/);
    expect(docLines, "doc records the re-based global lines floor").not.toBeNull();
    expect(docBranches, "doc records the re-based global branches floor").not.toBeNull();
    expect(docSrc, "doc records the re-based src/** lines floor").not.toBeNull();
    expect(config).toMatch(new RegExp(`lines:\\s*${docLines![1]},`));
    expect(config).toMatch(new RegExp(`branches:\\s*${docBranches![1]},`));
    expect(config).toMatch(new RegExp(`"src\\/\\*\\*":\\s*\\{\\s*lines:\\s*${docSrc![1]}`));
    expect(config).toMatch(/provider:\s*"istanbul"/);
    expect(doc).toMatch(/replaced by the istanbul provider/);
  });

  it("the doc's F-054 serial-pin note names the same flag the script pins (doc↔script, F-054 deliverable 2)", () => {
    // The "runs via" sentence is the instructive occurrence the F-054 spec
    // required updated; the dated `Command:` lines are historical records and
    // stay untouched. If the script's pin ever changes, this note must change
    // with it — pinned here so the doc cannot silently rot (F-015 pattern:
    // doc number == config number).
    const doc = read("docs/coverage-baseline.md");
    expect(doc).toMatch(/serial since F-054 \(2026-12-04, PROP-41\)/);
    const docFlag = doc.match(/`(--[\w-]+=\d+)`/)?.[1];
    expect(docFlag, "the doc's serial note names a backticked --flag=value").toBeDefined();
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.coverage).toContain(docFlag!);
  });
});
