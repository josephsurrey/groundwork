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

function filesWithJsdomPragma(): string[] {
  return allTestFiles().filter((file) => JSDOM_PRAGMA.test(read(file)));
}

// The F-029 classification: suites that render React or touch browser
// globals stay jsdom; everything else runs in node. src/data/stub-auth.test.ts
// (the F-059 split of data/stub.test.ts) stays jsdom because two of its tests
// exercise the real localStorage global (absent in node without
// --localstorage-file, so those tests would newly skip in node — an
// environment-dependent skip F-029's AC1 forbids); the task suites that
// moved out in the same split inject map-backed storage and run in node.
// F-036 adds src/SyncStatus.test.tsx (renders React components) to the set.
// F-046 adds src/MapScreen.test.tsx (renders React components) to the set.
// F-060 adds src/CaptureZoneMap.test.tsx (renders React components) to the set.
// F-063 adds src/SchedulesScreen.test.tsx (renders React components) to the set.
// F-064 adds src/ScheduleRow.test.tsx (renders a React component) to the set.
// F-072 adds src/lazy-chunk.test.tsx (renders React components) to the set.
const EXPECTED_JSDOM_SUITES = [
  "src/AccountsScreen.test.tsx",
  "src/App.test.tsx",
  "src/BoardScreen.test.tsx",
  "src/CaptureScreen.test.tsx",
  "src/CaptureZoneMap.test.tsx",
  "src/LoginScreen.test.tsx",
  "src/lazy-chunk.test.tsx",
  "src/MapScreen.test.tsx",
  "src/RecentTasks.test.tsx",
  "src/ScheduleRow.test.tsx",
  "src/SchedulesScreen.test.tsx",
  "src/SyncStatus.test.tsx",
  "src/TaskDetailScreen.test.tsx",
  "src/data/stub-auth.test.ts",
].sort();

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

  it("the jsdom pragma set is exactly the F-029 classification plus F-036/F-046/F-060/F-063/F-064's component suites and the F-059 split of data/stub (localStorage)", () => {
    expect(filesWithJsdomPragma()).toEqual(EXPECTED_JSDOM_SUITES);
  });

  it("every component suite (.test.tsx) opts into jsdom — a new one without the pragma would run in node and silently change skip counts", () => {
    const componentSuites = allTestFiles().filter((f) => f.endsWith(".tsx"));
    for (const suite of componentSuites) {
      expect(
        JSDOM_PRAGMA.test(read(suite)),
        `${suite} renders React components and must carry the ` +
          "`// @vitest-environment jsdom` pragma on its first line",
      ).toBe(true);
    }
    expect(componentSuites.length).toBeGreaterThanOrEqual(8);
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
