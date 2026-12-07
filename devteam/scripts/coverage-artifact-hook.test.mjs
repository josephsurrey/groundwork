// F-071 (PROP-49) tester verification: the globalSetup HOOK WRAPPER —
// devteam/scripts/coverage-artifact.mjs — between the vitest run and the
// tested writer (lib/coverage-artifact.mjs). The colocated writer test pins
// the summary→artifact transform, and src/coverage-config.test.ts pins the
// registration; nothing pinned the wrapper's own behavior: the coverageRun
// flag (a plain `pnpm test` run has coverage.enabled false and must NEVER
// write an artifact), the missing-summary warn-and-skip, the unresolvable
// HEAD warn-and-skip, a malformed summary warning instead of throwing, and
// the happy path writing into the WORKSPACE (not the tree). Those are pinned
// here against sandbox fixtures with loadConfig/gitCmd mocked — the real
// loadConfig would resolve the shared devteam/workspace and the real gitCmd
// the real HEAD, and a test must never write into the shared workspace.
//
// Node environment (no jsdom pragma — the F-029 classification set is
// untouched). No image or PDF file is read (text-only working agreement).

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const sandboxRoots = [];

vi.mock("./lib/config.mjs", () => ({
  loadConfig: () => currentConfig,
}));

vi.mock("./lib/worktree.mjs", () => ({
  gitCmd: (tree, args) =>
    gitResult.ok
      ? { ok: true, out: gitResult.commit, err: "" }
      : { ok: false, out: "", err: "not a git repository" },
}));

// The wrapper holds `coverageRun` in module state set by setup(); each test
// gets a fresh module so the flag cannot leak between cases.
async function freshHook() {
  vi.resetModules();
  return import("./coverage-artifact.mjs");
}

let currentConfig = null;
let gitResult = { ok: true, commit: "deadbee" };

const REAL_WARN = console.warn;
const REAL_LOG = console.log;

afterEach(() => {
  console.warn = REAL_WARN;
  console.log = REAL_LOG;
  gitResult = { ok: true, commit: "deadbee" };
  currentConfig = null;
  for (const dir of sandboxRoots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sandbox(label) {
  const dir = mkdtempSync(join(tmpdir(), `gw-cov-hook-${label}-`));
  sandboxRoots.push(dir);
  return dir;
}

function writeSummary(tree, summary) {
  const reports = join(tree, "node_modules", ".coverage");
  mkdirSync(reports, { recursive: true });
  writeFileSync(
    join(reports, "coverage-summary.json"),
    JSON.stringify(summary),
    "utf8",
  );
}

function istanbulSummary(tree) {
  return {
    [join(tree, "src", "data", "example.ts")]: {
      lines: { total: 10, covered: 8, skipped: 0, pct: 80 },
      statements: { total: 12, covered: 9, skipped: 0, pct: 75 },
      functions: { total: 4, covered: 4, skipped: 0, pct: 100 },
      branches: { total: 6, covered: 3, skipped: 0, pct: 50 },
    },
  };
}

function configure(tree, workspace) {
  currentConfig = {
    tree,
    workspace,
    devteam: workspace,
    state: join(workspace, "state"),
  };
}

describe("coverage-artifact globalSetup hook (F-071 tester, PROP-49)", () => {
  it("a plain test run (coverage disabled) never writes an artifact — teardown is a silent no-op", async () => {
    const tree = sandbox("plain-tree");
    const workspace = sandbox("plain-ws");
    configure(tree, workspace);
    writeSummary(tree, istanbulSummary(tree)); // a summary from some earlier run exists
    console.warn = vi.fn();
    console.log = vi.fn();

    const hook = await freshHook();
    hook.setup({ config: { coverage: { enabled: false } } });
    await hook.teardown();

    const outDir = join(workspace, "measurements", "coverage");
    expect(existsSync(outDir), "nothing written into the workspace").toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.log).not.toHaveBeenCalled();
  });

  it("a coverage run whose summary is missing warns and persists nothing (no stale artifact)", async () => {
    const tree = sandbox("nosum-tree");
    const workspace = sandbox("nosum-ws");
    configure(tree, workspace);
    console.warn = vi.fn();

    const hook = await freshHook();
    hook.setup({ config: { coverage: { enabled: true } } });
    await hook.teardown();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("no coverage-summary.json"),
    );
    expect(existsSync(join(workspace, "measurements", "coverage"))).toBe(false);
  });

  it("an unresolvable HEAD warns and persists nothing", async () => {
    const tree = sandbox("nogit-tree");
    const workspace = sandbox("nogit-ws");
    configure(tree, workspace);
    writeSummary(tree, istanbulSummary(tree));
    gitResult = { ok: false, commit: "" };
    console.warn = vi.fn();

    const hook = await freshHook();
    hook.setup({ config: { coverage: { enabled: true } } });
    await hook.teardown();

    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("could not resolve HEAD"),
    );
    expect(existsSync(join(workspace, "measurements", "coverage"))).toBe(false);
  });

  it("a malformed summary warns 'skipped' instead of throwing, and writes nothing", async () => {
    const tree = sandbox("bad-tree");
    const workspace = sandbox("bad-ws");
    configure(tree, workspace);
    const reports = join(tree, "node_modules", ".coverage");
    mkdirSync(reports, { recursive: true });
    writeFileSync(join(reports, "coverage-summary.json"), "{not json", "utf8");
    console.warn = vi.fn();

    const hook = await freshHook();
    hook.setup({ config: { coverage: { enabled: true } } });
    await hook.teardown();

    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("skipped:"));
    expect(existsSync(join(workspace, "measurements", "coverage"))).toBe(false);
  });

  it("the happy path writes the commit-keyed artifact into the WORKSPACE with recomputed totals", async () => {
    const tree = sandbox("happy-tree");
    const workspace = sandbox("happy-ws");
    configure(tree, workspace);
    writeSummary(tree, istanbulSummary(tree));
    gitResult = { ok: true, commit: "abc9876" };
    console.log = vi.fn();

    const hook = await freshHook();
    hook.setup({ config: { coverage: { enabled: true } } });
    await hook.teardown();

    const path = join(workspace, "measurements", "coverage", "abc9876-summary.json");
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("[coverage-artifact] wrote"),
    );
    expect(existsSync(path)).toBe(true);
    const artifact = JSON.parse(readFileSync(path, "utf8"));
    expect(artifact.commit).toBe("abc9876");
    expect(Object.keys(artifact.files)).toEqual(["src/data/example.ts"]);
    expect(artifact.total.lines).toEqual({ pct: 80, covered: 8, total: 10 });
    expect(artifact.total.branches).toEqual({ pct: 50, covered: 3, total: 6 });
    // Not in the tree: the artifact lands beside the other measurements, so
    // worktree recreation cannot lose it (PROP-49's whole point).
    expect(existsSync(join(tree, "measurements"))).toBe(false);
  });

  it("a coverage-enabled setup reports only ONE artifact per run and leaves no temp files", async () => {
    const tree = sandbox("clean-tree");
    const workspace = sandbox("clean-ws");
    configure(tree, workspace);
    writeSummary(tree, istanbulSummary(tree));
    const outDir = join(workspace, "measurements", "coverage");
    console.log = vi.fn(); // the wrapper's "wrote" line must not pollute gate stdout

    const hook = await freshHook();
    hook.setup({ config: { coverage: { enabled: true } } });
    await hook.teardown();
    await hook.teardown(); // a second close() on the same module state

    expect(readdirSync(outDir).sort()).toEqual(["deadbee-summary.json"]);
  });
});
