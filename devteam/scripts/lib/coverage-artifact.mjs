// F-071 (PROP-49): persist a per-commit coverage summary beside the other
// dev-team measurements. Every `pnpm coverage` run (serial and deterministic
// since the F-054 pin) ends with vitest's istanbul `json-summary` output;
// the teardown half of the coverage-artifact globalSetup hook copies it into
// devteam/workspace/measurements/coverage/<commit>-summary.json, so a
// disposition turn cites a persisted artifact instead of re-running the
// ~54 s serial coverage (the reason PROP-49 was raised).
//
// The persisted shape is deliberately slim — percentages RECOMPUTED from the
// covered/total counts plus the raw counts themselves, for lines/branches/
// functions only (istanbul's per-file `skipped` and `statements` blocks are
// dropped) — so a repo-sized artifact stays under the 20 KB bound. Totals
// are always SUMMED from the per-file entries here, never copied from
// istanbul's own `total` key: a reader (and the colocated test) can
// reconcile every total against the per-file sums exactly.

import { join, relative } from "node:path";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** The spec's artifact size bound (≤ ~20 KB for a repo-sized fixture). */
export const MAX_ARTIFACT_BYTES = 20 * 1024;

const METRICS = ["lines", "branches", "functions"];

/** istanbul's convention: a metric with no countable sites is 100%. */
function pct(covered, total) {
  return total === 0 ? 100 : Math.round((covered / total) * 10000) / 100;
}

/** Absolute istanbul path → repo-relative posix path (stable artifact keys). */
function relativeKey(filePath, root) {
  const rel = relative(root, filePath);
  if (rel === "" || rel.startsWith("..")) {
    return filePath.replaceAll("\\", "/");
  }
  return rel.replaceAll("\\", "/");
}

function slimEntry(filePath, metrics, sums, totals) {
  if (metrics === null || typeof metrics !== "object") {
    throw new Error(`coverage summary entry for ${filePath} is not an object`);
  }
  const entry = {};
  for (const metric of METRICS) {
    const counts = metrics[metric];
    if (
      counts === null ||
      typeof counts !== "object" ||
      typeof counts.covered !== "number" ||
      typeof counts.total !== "number"
    ) {
      throw new Error(
        `coverage summary entry for ${filePath} is missing ${metric} counts`,
      );
    }
    sums[metric] += counts.covered;
    totals[metric] += counts.total;
    entry[metric] = {
      pct: pct(counts.covered, counts.total),
      covered: counts.covered,
      total: counts.total,
    };
  }
  return entry;
}

/**
 * istanbul's coverage-summary.json → the persisted artifact object. Throws
 * (so the caller can warn-and-skip) on a summary with no per-file entries or
 * entries missing any metric's counts — a half-written report must never
 * become a citable artifact.
 */
export function summarizeCoverage(summary, { commit, createdAt, root } = {}) {
  if (summary === null || typeof summary !== "object") {
    throw new Error("coverage summary is not an object");
  }
  const base = root ?? process.cwd();
  const files = {};
  const sums = { lines: 0, branches: 0, functions: 0 };
  const totals = { lines: 0, branches: 0, functions: 0 };
  for (const [filePath, metrics] of Object.entries(summary)) {
    if (filePath === "total") continue;
    files[relativeKey(filePath, base)] = slimEntry(
      filePath,
      metrics,
      sums,
      totals,
    );
  }
  if (Object.keys(files).length === 0) {
    throw new Error("coverage summary has no per-file entries");
  }
  return {
    kind: "coverage-summary",
    commit,
    createdAt,
    files,
    total: {
      lines: {
        pct: pct(sums.lines, totals.lines),
        covered: sums.lines,
        total: totals.lines,
      },
      branches: {
        pct: pct(sums.branches, totals.branches),
        covered: sums.branches,
        total: totals.branches,
      },
      functions: {
        pct: pct(sums.functions, totals.functions),
        covered: sums.functions,
        total: totals.functions,
      },
    },
  };
}

/**
 * Write the commit-keyed artifact into outDir. Idempotent: an existing
 * artifact for the same commit is atomically OVERWRITTEN (temp file +
 * rename — never appended, never half-written; the same guarantee as
 * lib/config.mjs's writeJsonAtomic, but compact — the artifact is
 * machine-read and its ≤ 20 KB budget leaves no room for pretty-printing).
 * Returns the written path.
 */
export function writeCoverageArtifact({
  summary,
  commit,
  outDir,
  root,
  createdAt = new Date().toISOString(),
}) {
  if (typeof commit !== "string" || commit.trim() === "") {
    throw new Error("coverage artifact needs a commit hash");
  }
  const key = commit.trim();
  const artifact = summarizeCoverage(summary, { commit: key, createdAt, root });
  const path = join(outDir, `${key}-summary.json`);
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(outDir, { recursive: true });
  writeFileSync(tmp, JSON.stringify(artifact), "utf8");
  rmSync(path, { force: true });
  renameSync(tmp, path);
  return path;
}
