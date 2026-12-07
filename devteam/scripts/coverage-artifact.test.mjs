// F-071 (PROP-49) verification: the coverage-artifact writer is pinned as a
// colocated script test. The fixture is a repo-SIZED istanbul coverage-summary
// (64 covered files — this repo's covered-module count — in istanbul's own
// shape, including the `skipped` and `statements` blocks the writer drops),
// written to a scratch outDir; the assertions check the spec's four claims:
// the artifact exists at the commit-keyed path, it carries a per-file entry
// for every covered file, its totals reconcile with the per-file sums (and
// percentages with the counts), the file stays ≤ 20 KB, and a rewrite for the
// same commit is an idempotent OVERWRITE — never appended, never duplicated.
//
// The test does NOT run `pnpm coverage` (same reason as the F-015 guards:
// coverage stays out of the five-gate set and a coverage run inside `pnpm
// test` would re-run the whole suite). All assertions are on files this test
// itself wrote — no image or PDF file is read (text-only working agreement).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  MAX_ARTIFACT_BYTES,
  writeCoverageArtifact,
} from "./lib/coverage-artifact.mjs";

const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchDir(label) {
  const dir = mkdtempSync(join(tmpdir(), `gw-cov-artifact-${label}-`));
  dirs.push(dir);
  return dir;
}

/** A countable istanbul metric block (the writer reads covered/total only). */
function metric(covered, total) {
  return { total, covered, skipped: 0, pct: 0 };
}

/** A repo-sized istanbul coverage-summary: 64 files under a fixture root.
 * Paths mirror the real covered modules' shape (nested src/data, screens,
 * 15–40 char basenames) so the size bound below is an honest repo-sized
 * measurement, not a shortest-case one. */
function fixtureSummary(root, { variation = 0 } = {}) {
  const summary = {};
  const segments = ["src/data", "src/screens", "src/tasks", "src/map"];
  for (let i = 0; i < 64; i += 1) {
    const linesTotal = 200;
    const linesCovered = (i === 0 ? 0 : 180 + ((i + variation) % 20));
    const branchTotal = 50;
    const branchCovered = 40 + ((i + variation) % 10);
    const fnTotal = 12;
    const name = `module-${i}-${"sector".repeat(1 + (i % 5)).slice(0, 6 + (i % 22))}.ts`;
    summary[join(root, segments[i % segments.length], name)] = {
      lines: metric(linesCovered, linesTotal),
      statements: metric(linesCovered + 4, linesTotal + 4),
      functions: metric(fnTotal, fnTotal),
      branches: metric(branchCovered, branchTotal),
    };
  }
  return summary;
}

/** istanbul's own `total` entry: exact sums over the per-file entries. */
function istanbulTotal(summary) {
  const total = {
    lines: metric(0, 0),
    statements: metric(0, 0),
    functions: metric(0, 0),
    branches: metric(0, 0),
  };
  for (const [path, metrics] of Object.entries(summary)) {
    if (path === "total") continue;
    for (const key of Object.keys(total)) {
      total[key].covered += metrics[key].covered;
      total[key].total += metrics[key].total;
    }
  }
  return total;
}

function readArtifact(outDir, commit) {
  return JSON.parse(readFileSync(join(outDir, `${commit}-summary.json`), "utf8"));
}

describe("coverage artifact writer (F-071, PROP-49)", () => {
  it("writes the artifact at the commit-keyed path with a per-file entry for every covered file", () => {
    const root = scratchDir("root");
    const outDir = scratchDir("out");
    const summary = fixtureSummary(root);
    summary.total = istanbulTotal(summary);

    const path = writeCoverageArtifact({
      summary,
      commit: "abc1234",
      outDir,
      root,
    });
    expect(path).toBe(join(outDir, "abc1234-summary.json"));
    expect(existsSync(path)).toBe(true);

    const artifact = readArtifact(outDir, "abc1234");
    expect(artifact.kind).toBe("coverage-summary");
    expect(artifact.commit).toBe("abc1234");
    const expectedFiles = Object.keys(summary)
      .filter((key) => key !== "total")
      .map((absolute) => absolute.slice(root.length + 1).replaceAll("\\", "/"))
      .sort();
    expect(Object.keys(artifact.files).sort()).toEqual(expectedFiles);
    for (const entry of Object.values(artifact.files)) {
      for (const metricName of ["lines", "branches", "functions"]) {
        // The istanbul `skipped`/`statements` blocks are dropped, every kept
        // metric carries the recomputed percentage plus the raw counts.
        expect(Object.keys(entry[metricName]).sort()).toEqual(["covered", "pct", "total"]);
      }
    }
  });

  it("totals reconcile with the per-file sums and pcts with the counts", () => {
    const root = scratchDir("root");
    const outDir = scratchDir("out");
    const summary = fixtureSummary(root);
    summary.total = istanbulTotal(summary);
    writeCoverageArtifact({ summary, commit: "abc1234", outDir, root });

    const artifact = readArtifact(outDir, "abc1234");
    const sums = { lines: { covered: 0, total: 0 }, branches: { covered: 0, total: 0 }, functions: { covered: 0, total: 0 } };
    for (const entry of Object.values(artifact.files)) {
      for (const metricName of Object.keys(sums)) {
        sums[metricName].covered += entry[metricName].covered;
        sums[metricName].total += entry[metricName].total;
      }
    }
    for (const metricName of Object.keys(sums)) {
      expect(artifact.total[metricName].covered).toBe(sums[metricName].covered);
      expect(artifact.total[metricName].total).toBe(sums[metricName].total);
      // The totals also agree with istanbul's own total entry — the writer
      // summed every file, none dropped.
      expect(artifact.total[metricName].covered).toBe(summary.total[metricName].covered);
      const expectedPct = sums[metricName].total === 0
        ? 100
        : Math.round((sums[metricName].covered / sums[metricName].total) * 10000) / 100;
      expect(artifact.total[metricName].pct).toBe(expectedPct);
    }
  });

  it("a repo-sized fixture stays under the 20 KB bound", () => {
    const root = scratchDir("root");
    const outDir = scratchDir("out");
    const summary = fixtureSummary(root);
    summary.total = istanbulTotal(summary);
    const path = writeCoverageArtifact({ summary, commit: "abc1234", outDir, root });
    const size = statSync(path).size;
    expect(size).toBeLessThanOrEqual(MAX_ARTIFACT_BYTES);
    expect(size).toBeLessThanOrEqual(20 * 1024);
  });

  it("an existing artifact for the same commit is overwritten idempotently, never appended", () => {
    const root = scratchDir("root");
    const outDir = scratchDir("out");
    const first = fixtureSummary(root);
    first.total = istanbulTotal(first);
    const path = writeCoverageArtifact({ summary: first, commit: "abc1234", outDir, root });
    const firstBytes = readFileSync(path, "utf8");

    // Same commit, changed numbers: the file now holds exactly the new run.
    // (createdAt is pinned so byte comparisons below are purely about content.)
    const STAMP = "2026-12-08T00:00:00.000Z";
    const second = fixtureSummary(root, { variation: 3 });
    second.total = istanbulTotal(second);
    writeCoverageArtifact({ summary: second, commit: "abc1234", outDir, root, createdAt: STAMP });
    const after = readArtifact(outDir, "abc1234");
    expect(after.total.lines.covered).toBe(second.total.lines.covered);
    expect(after.total.branches.covered).toBe(second.total.branches.covered);
    // Byte-identical rewrite for an identical summary (no growth, no .tmp litter).
    writeCoverageArtifact({ summary: second, commit: "abc1234", outDir, root, createdAt: STAMP });
    const secondBytes = readFileSync(path, "utf8");
    writeCoverageArtifact({ summary: second, commit: "abc1234", outDir, root, createdAt: STAMP });
    expect(readFileSync(path, "utf8")).toBe(secondBytes);
    expect(readdirSync(outDir).sort()).toEqual(["abc1234-summary.json"]);
    expect(readFileSync(path, "utf8").length).toBeGreaterThan(0);
    // And the first run's bytes are gone (overwritten, not appended).
    expect(readFileSync(path, "utf8")).not.toBe(firstBytes);
  });

  it("refuses a malformed summary or a missing commit without writing anything", () => {
    const root = scratchDir("root");
    const outDir = scratchDir("out");
    expect(() => writeCoverageArtifact({ summary: {}, commit: "abc1234", outDir, root })).toThrow(/no per-file entries/);
    expect(() => writeCoverageArtifact({ summary: { "src/x.ts": { lines: {} } }, commit: "abc1234", outDir, root })).toThrow(/missing lines counts/);
    expect(() => writeCoverageArtifact({ summary: fixtureSummary(root), commit: "  ", outDir, root })).toThrow(/commit hash/);
    expect(existsSync(outDir) ? readdirSync(outDir) : []).toEqual([]);
  });
});
