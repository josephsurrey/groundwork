// F-071 (PROP-49): persist the coverage summary after every coverage run.
//
// Registered as a vitest globalSetup hook (vite.config.ts). Vitest runs
// globalSetup `setup` before the tests and the `teardown` export when the
// run closes — AFTER the coverage reports are written (the provider's
// reportCoverage happens in the run's finally, teardown in the later
// close()). Setup records whether THIS run has coverage enabled (a plain
// `pnpm test` must not touch coverage outputs), and teardown copies the
// istanbul json-summary into the shared dev-team workspace, keyed by the
// current commit.
//
// The write is deliberately best-effort: persistence is observability, so a
// broken write warns instead of failing the coverage run it observes — a
// red-but-advisory run (F-041 pattern) still produces its artifact, and the
// threshold verdict stays the coverage run's own business.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { loadConfig } from "./lib/config.mjs";
import { writeCoverageArtifact } from "./lib/coverage-artifact.mjs";
import { gitCmd } from "./lib/worktree.mjs";

let coverageRun = false;

export function setup(project) {
  coverageRun = project?.config?.coverage?.enabled === true;
}

export function teardown() {
  if (!coverageRun) return;
  try {
    const config = loadConfig();
    const summaryPath = join(
      config.tree,
      "node_modules",
      ".coverage",
      "coverage-summary.json",
    );
    if (!existsSync(summaryPath)) {
      console.warn(
        "[coverage-artifact] no coverage-summary.json in the reports directory; nothing persisted",
      );
      return;
    }
    const commit = gitCmd(config.tree, ["rev-parse", "--short", "HEAD"]);
    if (!commit.ok) {
      console.warn(
        "[coverage-artifact] could not resolve HEAD; nothing persisted",
      );
      return;
    }
    const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
    const path = writeCoverageArtifact({
      summary,
      commit: commit.out,
      root: config.tree,
      outDir: join(config.workspace, "measurements", "coverage"),
    });
    console.log(`[coverage-artifact] wrote ${path}`);
  } catch (error) {
    console.warn(
      `[coverage-artifact] skipped: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
