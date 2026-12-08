import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-029 verification guard (PROP-5): jsdom is scoped to the DOM suites. The
// scoping mechanism is the version-safe pair — `environment: "node"` as the
// default in vite.config.ts (environmentMatchGlobs was removed with the
// Vitest 3 config API and must not be reintroduced) plus per-file
// `// @vitest-environment jsdom` pragmas on the suites that genuinely need a
// DOM. These guards pin the classification so drift fails loudly:
//
//   * a NEW component suite (`.test.tsx`) created without the pragma would
//     run in node — any `typeof localStorage !== "undefined"` gate inside it
//     (see data/stub.test.ts) would newly SKIP, silently changing the skip
//     count F-029's AC1 pinned;
//   * re-adding a jsdom pragma to a pure-logic suite (the F-029 regression:
//     task-summary.test.ts carried one until F-029 removed it) re-pays the
//     per-file jsdom setup cost the feature exists to remove;
//   * swapping the mechanism to environmentMatchGlobs would rely on a config
//     key Vitest 3 no longer supports.
//
// All paths are relative to the repo root (vitest runs with cwd = the
// package root) and stay within the node surface declared in
// src/node-builtins.d.ts. All assertions are on file text and directory
// listings — no image or PDF file is read by these tests (text-only working
// agreement).

const read = (relativePath: string): string =>
  readFileSync(relativePath, "utf8");

/** Every *.test.ts(x) file under a root directory, forward-slash relative. */
function walkTestFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(child);
      } else if (/\.test\.(ts|tsx)$/.test(entry.name)) {
        found.push(child);
      }
    }
  };
  walk(root);
  return found;
}

function allTestFiles(): string[] {
  return [...walkTestFiles("src"), ...walkTestFiles("supabase")].sort();
}

const JSDOM_PRAGMA = /^\s*\/\/\s*@vitest-environment\s+jsdom\s*$/m;

// The F-029 classification, structurally expressed (F-073, PROP-56): jsdom
// is scoped to suites that render React or touch browser globals — exactly
// the invariant the old exact-filename list (`EXPECTED_JSDOM_SUITES`)
// approximated. The list churned on every new component suite (the F-036,
// F-046, F-060, F-063, F-064, F-072 "adds <file> to the set" pin moves); the
// structural form needs no maintenance:
//
//   * every `.test.tsx` (component suite) MUST carry the pragma;
//   * every `.test.ts` carrying the pragma MUST name a browser global in its
//     own text — the justification for leaving the node default (the
//     stub-auth.test.ts class: tests exercising the real localStorage
//     global);
//   * everything else stays node — the F-029 regression (task-summary) is
//     the canary below.
//
// `pragmaViolations` is pure and fixture-driven: the benign/mutation
// scenarios below (F-066 mutation-sensitivity convention) run it against
// synthetic file lists, so a benign NEW `.test.tsx` passes without touching
// any pin. src/data/stub-auth.test.ts (the F-059 split of data/stub.test.ts)
// stays jsdom because two of its tests exercise the real localStorage global
// (absent in node without --localstorage-file, so those tests would newly
// skip in node — an environment-dependent skip F-029's AC1 forbids).
const BROWSER_GLOBAL =
  /\b(document|window|localStorage|sessionStorage|navigator|HTMLElement|requestAnimationFrame|matchMedia)\b/;

type SuiteText = { path: string; text: string };

/**
 * The F-029 classification as violations: every component suite (`.test.tsx`)
 * opts into jsdom; every non-component suite carrying the pragma justifies it
 * by touching a browser global; nothing else leaves node.
 */
function pragmaViolations(files: SuiteText[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    const hasPragma = JSDOM_PRAGMA.test(file.text);
    if (file.path.endsWith(".tsx")) {
      if (!hasPragma) {
        violations.push(
          `${file.path} renders React components and must carry the ` +
            "`// @vitest-environment jsdom` pragma on its first line",
        );
      }
    } else if (hasPragma && !BROWSER_GLOBAL.test(file.text)) {
      violations.push(
        `${file.path} carries the jsdom pragma but touches no browser ` +
          "global — jsdom is scoped to suites that render React or touch " +
          "browser globals (the F-029 classification); drop the pragma",
      );
    }
  }
  return violations;
}

describe("vitest environment scoping (F-029, PROP-5)", () => {
  it("the default test environment in vite.config.ts is node (the scoping foundation)", () => {
    const config = read("vite.config.ts");
    const match = config.match(/test:\s*\{[^]*?environment:\s*"([^"]+)"/);
    expect(match, "vite.config.ts must declare test.environment").not.toBeNull();
    expect(match?.[1]).toBe("node");
  });

  it("the scoping mechanism is per-file pragma over a node default — NOT environmentMatchGlobs (removed with the Vitest 3 config API)", () => {
    const config = read("vite.config.ts");
    expect(config).not.toMatch(/environmentMatchGlobs/);
  });

  it("the jsdom pragma set matches the F-029 classification itself (F-073, PROP-56 — replaces the exact filename list)", () => {
    // Every .test.tsx carries the pragma; every .test.ts carrying the pragma
    // justifies it with a browser global; nothing else left node. A benign
    // new component suite now passes without touching this guard.
    const files = allTestFiles().map((path) => ({ path, text: read(path) }));
    expect(pragmaViolations(files)).toEqual([]);
    // Sanity that the walk actually found the component suites (the floor
    // the F-029 era set — a silently-broken walk must fail loudly).
    const componentSuites = files.filter((f) => f.path.endsWith(".tsx"));
    expect(componentSuites.length).toBeGreaterThanOrEqual(8);
  });

  it("fixture: a benign NEW component suite (.test.tsx with the pragma) passes without touching any pin (AC 2)", () => {
    const fixtures: SuiteText[] = [
      { path: "src/Existing.test.tsx", text: "// @vitest-environment jsdom\n" },
      {
        path: "src/NewFeature.test.tsx",
        text: "// @vitest-environment jsdom\nimport { describe, it } from 'vitest';\n",
      },
    ];
    expect(pragmaViolations(fixtures)).toEqual([]);
  });

  it("mutation: a new component suite WITHOUT the pragma fails the classification", () => {
    const violations = pragmaViolations([
      { path: "src/NewFeature.test.tsx", text: "import { describe } from 'vitest';\n" },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/must carry the/);
  });

  it("mutation: a .test.ts with the pragma but no browser global fails the classification", () => {
    const violations = pragmaViolations([
      { path: "src/pure-logic.test.ts", text: "// @vitest-environment jsdom\nconst x = 1;\n" },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/touches no browser global/);
  });

  it("fixture: the stub-auth class (.test.ts touching a real browser global) keeps its pragma", () => {
    const violations = pragmaViolations([
      {
        path: "src/data/stub-auth.test.ts",
        text: "// @vitest-environment jsdom\nconst HAS = typeof localStorage !== 'undefined';\n",
      },
    ]);
    expect(violations).toEqual([]);
  });

  it("boundary (F-073 tester): the pragma is detected wherever vitest itself detects it — not only line 1", () => {
    // Live-probed on vitest 3.2.7 (the pinned version): a `.test.tsx` with
    // the pragma on line 3 (after an import) and one with it on the LAST
    // line both ran in jsdom (`typeof document === "object"`), so the
    // multiline-anywhere check matches the runtime's own semantics. The
    // guard must NOT demand a first-line pragma the runtime doesn't need.
    const violations = pragmaViolations([
      {
        path: "src/Probe.test.tsx",
        text: "import { describe } from 'vitest';\n// @vitest-environment jsdom\ndescribe('x', () => {});\n",
      },
    ]);
    expect(violations).toEqual([]);
  });

  it("the F-045 rework: vitest testTimeout stays at least 15000ms (the 5000ms default starved under parallel fork load)", () => {
    // F-045 rework (2026-12-03): the orchestrator's independent test-gate run
    // failed with a 5094ms timeout in run-verdict-nudge-miss-guard.test.mjs —
    // stub-seam async tests do no real I/O but a starved worker under 49-file
    // parallel load can exceed the 5000ms default (the F-045 tester had
    // already flagged the same timing-sensitive suites flaking under parallel
    // coverage workers). The design doc amendment (2026-12-03, F-045 rework)
    // pins the mechanism: vite.config.ts testTimeout >= 15000. A genuine hang
    // still fails; normal tests finish in <600ms. If this guard ever fails,
    // the timeout was silently lowered back into the starvation window.
    const config = read("vite.config.ts");
    const match = config.match(/testTimeout:\s*(\d[\d_ ]*)/);
    expect(match, "vite.config.ts must declare test.timeout").not.toBeNull();
    const declared = Number((match?.[1] ?? "0").replace(/[\s_]/g, ""));
    expect(declared).toBeGreaterThanOrEqual(15000);
  });

  it("the F-029 regression: task-summary.test.ts (pure formatting logic) carries NO jsdom pragma", () => {
    const suite = read("src/task-summary.test.ts");
    expect(suite).not.toMatch(JSDOM_PRAGMA);
    // And it stays pure: no DOM/browser globals in the suite or the module
    // under test (the reason F-029 could reclassify it to node).
    for (const file of ["src/task-summary.test.ts", "src/task-summary.ts"]) {
      expect(read(file)).not.toMatch(/\b(document|window|localStorage)\b/);
    }
  });
});
