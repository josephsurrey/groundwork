// F-056 (PROP-42, PROP-24 steps 2-3): orchestrator startup self-attestation
// and the stale-copy defect line in the report lane.
//
// Pins, per the spec's ACs:
//   * attestOrchestratorStart — the startup record carries BOTH hashes (and
//     byte lengths) with a correct matchesRepo; a missing repo copy records
//     repoCopyMissing with matchesRepo null and no guessed hashes; the
//     last-10 retention.
//   * staleOrchestratorDefectLine — the exact defect line on a mismatch; null
//     on a match, a null record, or a missing baseline (never guess).
//   * flagStaleOrchestrator — at the phase boundary, ONE defect line appended
//     to the existing report lane; WARN-ONLY (deliverable 3): no throw, no
//     exit, nothing refused — a mismatch's only effects are the log line and
//     the report line.
//
// Everything stateful is injected via the getVerdict context pattern (F-044)
// or pointed at temp dirs — no real state.json, no MORNING-REVIEW, no
// pipeline start (run.mjs's direct-execution guard keeps the import
// side-effect free). Node environment by default (no jsdom pragma — the
// F-029 guard only scopes src/supabase suites; this suite touches no DOM).

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import {
  attestOrchestratorStart,
  flagStaleOrchestrator,
  latestStartupRecord,
  staleOrchestratorDefectLine,
} from "./run.mjs";

const EXECUTING = "// executing orchestrator copy\n";
const SAME_LENGTH = EXECUTING.replace("executing", "repo     "); // 9 chars for 9 chars

let roots = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "f056-"));
  roots.push(root);
  const executingPath = join(root, "executing-run.mjs");
  const repoPath = join(root, "repo-run.mjs");
  const recordsPath = join(root, "state", "orchestrator-startup.json");
  const reportPath = join(root, "MORNING-REVIEW.md");
  writeFileSync(executingPath, EXECUTING);
  writeFileSync(repoPath, EXECUTING);
  const calls = { logs: [], appends: [] };
  return {
    root,
    executingPath,
    repoPath,
    recordsPath,
    reportPath,
    calls,
    ctx(overrides = {}) {
      return {
        executingPath,
        repoPath,
        recordsPath,
        at: "2026-12-04T06:00:00.000Z",
        log: (line) => calls.logs.push(line),
        ...overrides,
      };
    },
  };
}

/** flagStaleOrchestrator fixture: injected log/exists/append, no real fs. */
function flagFixture(record, overrides = {}) {
  const calls = { logs: [], appends: [] };
  const ctx = {
    config: { devteam: "devteam-root" },
    record,
    log: (line) => calls.logs.push(line),
    exists: () => true,
    append: (path, text) => calls.appends.push({ path, text }),
    ...overrides,
  };
  return { calls, ctx };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = (text) => createHash("sha256").update(text).digest("hex");

describe("attestOrchestratorStart — the startup record (F-056 AC 1)", () => {
  it("identical copies: both hashes + byte lengths recorded, matchesRepo true, persisted", () => {
    const f = fixture();
    const record = attestOrchestratorStart(f.ctx());
    expect(record.at).toBe("2026-12-04T06:00:00.000Z");
    expect(record.executingBytes).toBe(EXECUTING.length);
    expect(record.repoBytes).toBe(EXECUTING.length);
    expect(record.executingSha256).toBe(sha(EXECUTING));
    expect(record.repoSha256).toBe(sha(EXECUTING));
    expect(record.matchesRepo).toBe(true);
    const stored = JSON.parse(readFileSync(f.recordsPath, "utf8"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toEqual(record);
    expect(latestStartupRecord(f.recordsPath)).toEqual(record);
  });

  it("drifted copies: byte length AND sha256 both recorded, matchesRepo false (warn-only: it just returns)", () => {
    const f = fixture();
    const drifted = "// repo copy that drifted\n";
    writeFileSync(f.repoPath, drifted);
    const record = attestOrchestratorStart(f.ctx());
    expect(record.executingBytes).not.toBe(record.repoBytes);
    expect(record.executingSha256).toBe(sha(EXECUTING));
    expect(record.repoSha256).toBe(sha(drifted));
    expect(record.matchesRepo).toBe(false);
  });

  it("same byte length, different bytes: the hash catches what size alone misses", () => {
    const f = fixture();
    expect(SAME_LENGTH.length).toBe(EXECUTING.length);
    expect(SAME_LENGTH).not.toBe(EXECUTING);
    writeFileSync(f.repoPath, SAME_LENGTH);
    const record = attestOrchestratorStart(f.ctx());
    expect(record.executingBytes).toBe(record.repoBytes);
    expect(record.matchesRepo).toBe(false);
  });

  it("repoCopyMissing: matchesRepo null, no guessed repo hashes, the log line", () => {
    const f = fixture();
    const missing = join(f.root, "nope", "run.mjs");
    expect(existsSync(missing)).toBe(false);
    const record = attestOrchestratorStart(f.ctx({ repoPath: missing }));
    expect(record.repoPath).toBe(missing);
    expect(record.repoCopyMissing).toBe(true);
    expect(record.matchesRepo).toBeNull();
    expect(record.repoBytes).toBeUndefined();
    expect(record.repoSha256).toBeUndefined();
    expect(f.calls.logs.some((l) => l.includes("repoCopyMissing") && l.includes(missing))).toBe(true);
  });

  it("retention: one record per start, only the LAST 10 kept", () => {
    const f = fixture();
    for (let i = 0; i < 12; i++) {
      attestOrchestratorStart(f.ctx({ at: `start-${String(i).padStart(2, "0")}` }));
    }
    const stored = JSON.parse(readFileSync(f.recordsPath, "utf8"));
    expect(stored).toHaveLength(10);
    expect(stored[0].at).toBe("start-02");
    expect(stored.at(-1).at).toBe("start-11");
    expect(latestStartupRecord(f.recordsPath).at).toBe("start-11");
  });
});

describe("staleOrchestratorDefectLine — the report-lane defect line (F-056)", () => {
  it("a mismatch renders the exact size defect line", () => {
    expect(staleOrchestratorDefectLine({ matchesRepo: false, executingBytes: 83525, repoBytes: 84100 })).toBe(
      "executing orchestrator 83525 B ≠ repo 84100 B; breakers inactive",
    );
  });

  it("never guesses: a match, a null record, and a missing baseline all produce no line", () => {
    expect(staleOrchestratorDefectLine({ matchesRepo: true, executingBytes: 1, repoBytes: 1 })).toBeNull();
    expect(staleOrchestratorDefectLine(null)).toBeNull();
    expect(staleOrchestratorDefectLine(undefined)).toBeNull();
    expect(staleOrchestratorDefectLine({ matchesRepo: null, repoCopyMissing: true })).toBeNull();
  });
});

describe("flagStaleOrchestrator — the phase-boundary flag (F-056 AC 1/AC 2)", () => {
  it("mismatch: ONE defect line appended to the existing report lane + the log line", () => {
    const { calls, ctx } = flagFixture({ matchesRepo: false, executingBytes: 83525, repoBytes: 84100 });
    const line = flagStaleOrchestrator(ctx);
    expect(line).toBe("executing orchestrator 83525 B ≠ repo 84100 B; breakers inactive");
    expect(calls.appends).toHaveLength(1);
    expect(calls.appends[0].path).toBe(join("devteam-root", "MORNING-REVIEW.md"));
    expect(calls.appends[0].text).toContain(`- ORCHESTRATOR STALENESS (F-056, PROP-42): ${line}`);
    expect(calls.logs.some((l) => l.includes(line))).toBe(true);
  });

  it("match or no record: no append, no log, null return", () => {
    const ok = flagFixture({ matchesRepo: true, executingBytes: 1, repoBytes: 1 });
    expect(flagStaleOrchestrator(ok.ctx)).toBeNull();
    expect(ok.calls.appends).toHaveLength(0);
    expect(ok.calls.logs).toHaveLength(0);
    const none = flagFixture(null);
    expect(flagStaleOrchestrator(none.ctx)).toBeNull();
    expect(none.calls.appends).toHaveLength(0);
    expect(none.calls.logs).toHaveLength(0);
  });

  it("a missing report lane: the defect line is logged, nothing appended", () => {
    const { calls, ctx } = flagFixture({ matchesRepo: false, executingBytes: 10, repoBytes: 20 }, { exists: () => false });
    const line = flagStaleOrchestrator(ctx);
    expect(line).toBe("executing orchestrator 10 B ≠ repo 20 B; breakers inactive");
    expect(calls.appends).toHaveLength(0);
    expect(calls.logs.some((l) => l.includes(line))).toBe(true);
  });

  it("warn-only (AC 2): a mismatch never throws or exits — an append failure degrades to the log", () => {
    const { calls, ctx } = flagFixture(
      { matchesRepo: false, executingBytes: 10, repoBytes: 20 },
      {
        append: () => {
          throw new Error("disk gone");
        },
      },
    );
    const line = flagStaleOrchestrator(ctx);
    expect(line).toBe("executing orchestrator 10 B ≠ repo 20 B; breakers inactive");
    expect(calls.logs.some((l) => l.includes("report append failed") && l.includes("disk gone"))).toBe(true);
  });
});
