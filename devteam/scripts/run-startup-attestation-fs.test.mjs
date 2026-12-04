// F-056 follow-up (gv-tester): the real-fs paths and corrupt-state edges the
// primary suite deliberately injects away.
//
// Pins:
//   * flagStaleOrchestrator's REAL fs path (existsSync + appendFileSync) — the
//     primary suite injects both, so a regression there (wrong path join,
//     dropped encoding, clobbered prior content) would pass it.
//   * attestOrchestratorStart against a records file that is BOM'd (Windows
//     editors add one — config's readJsonIfExists strips it), corrupt, or a
//     non-array object: the next start must never crash on legacy/damaged
//     state.
//   * matchesRepo is CONTENT-based: identical bytes at different paths is
//     still a match (path is never consulted).
//   * the 0-byte executing-copy boundary renders the exact defect line.
//
// Node environment by default (no jsdom pragma — no DOM here; F-029 scopes
// src/supabase suites only). Temp dirs only — no real state.json, no real
// MORNING-REVIEW, no pipeline start (run.mjs's direct-execution guard keeps
// the import side-effect free).

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  attestOrchestratorStart,
  flagStaleOrchestrator,
  staleOrchestratorDefectLine,
} from "./run.mjs";

const EXECUTING = "// executing v1\n"; // 16 bytes

let roots = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "f056-fs-"));
  roots.push(root);
  mkdirSync(join(root, "state"), { recursive: true });
  const executingPath = join(root, "exec.mjs");
  const repoPath = join(root, "repo.mjs");
  const recordsPath = join(root, "state", "orchestrator-startup.json");
  writeFileSync(executingPath, EXECUTING);
  writeFileSync(repoPath, EXECUTING);
  return { root, executingPath, repoPath, recordsPath };
}

const ctx = (f, overrides = {}) => ({
  executingPath: f.executingPath,
  repoPath: f.repoPath,
  recordsPath: f.recordsPath,
  at: "2026-12-04T06:00:00.000Z",
  log: () => {},
  ...overrides,
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("flagStaleOrchestrator — the REAL fs append path (F-056)", () => {
  it("appends the exact bytes to a real MORNING-REVIEW.md, preserving prior content, exactly once", () => {
    const f = fixture();
    const reportPath = join(f.root, "MORNING-REVIEW.md");
    writeFileSync(reportPath, "# MORNING-REVIEW\n\nexisting content\n", "utf8");
    const line = flagStaleOrchestrator({
      config: { devteam: f.root },
      record: { matchesRepo: false, executingBytes: 68037, repoBytes: 89330 },
      log: () => {},
    });
    expect(line).toBe("executing orchestrator 68037 B ≠ repo 89330 B; breakers inactive");
    const after = readFileSync(reportPath, "utf8");
    expect(after.startsWith("# MORNING-REVIEW\n\nexisting content\n")).toBe(true);
    expect(after.endsWith(`\n- ORCHESTRATOR STALENESS (F-056, PROP-42): ${line}\n`)).toBe(true);
    expect((after.match(/ORCHESTRATOR STALENESS/g) ?? []).length).toBe(1);
  });

  it("a missing report lane creates nothing and does not throw", () => {
    const f = fixture();
    const reportPath = join(f.root, "MORNING-REVIEW.md");
    expect(existsSync(reportPath)).toBe(false);
    const line = flagStaleOrchestrator({
      config: { devteam: f.root },
      record: { matchesRepo: false, executingBytes: 1, repoBytes: 2 },
      log: () => {},
    });
    expect(line).toBe("executing orchestrator 1 B ≠ repo 2 B; breakers inactive");
    expect(existsSync(reportPath)).toBe(false);
  });
});

describe("attestOrchestratorStart — damaged legacy records (F-056)", () => {
  it("a BOM'd records file still parses: the new record appends after the old", () => {
    const f = fixture();
    writeFileSync(f.recordsPath, "\uFEFF" + JSON.stringify([{ at: "old", matchesRepo: true }]), "utf8");
    const record = attestOrchestratorStart(ctx(f));
    expect(record.matchesRepo).toBe(true);
    const stored = JSON.parse(readFileSync(f.recordsPath, "utf8").replace(/^\uFEFF/, ""));
    expect(stored).toHaveLength(2);
    expect(stored[0].at).toBe("old");
    expect(stored[1].at).toBe("2026-12-04T06:00:00.000Z");
  });

  it("a corrupt records file is recovered to a single fresh record (unreadable prior state dropped)", () => {
    const f = fixture();
    writeFileSync(f.recordsPath, "{not json", "utf8");
    const record = attestOrchestratorStart(ctx(f));
    expect(record.at).toBe("2026-12-04T06:00:00.000Z");
    expect(record.matchesRepo).toBe(true);
    const stored = JSON.parse(readFileSync(f.recordsPath, "utf8"));
    expect(stored).toHaveLength(1);
  });

  it("a non-array records file is recovered rather than crashing the start", () => {
    const f = fixture();
    writeFileSync(f.recordsPath, JSON.stringify({ at: "junk" }), "utf8");
    const record = attestOrchestratorStart(ctx(f));
    expect(record.matchesRepo).toBe(true);
    const stored = JSON.parse(readFileSync(f.recordsPath, "utf8"));
    expect(Array.isArray(stored)).toBe(true);
    expect(stored).toHaveLength(1);
  });
});

describe("matchesRepo is content-based, not path-based (F-056)", () => {
  it("identical bytes at different paths record matchesRepo true", () => {
    const f = fixture();
    const record = attestOrchestratorStart(ctx(f));
    expect(record.executingPath).not.toBe(record.repoPath);
    expect(record.matchesRepo).toBe(true);
  });

  it("the 0-byte boundary: an empty executing copy is a mismatch with the exact line", () => {
    const f = fixture();
    writeFileSync(f.executingPath, "");
    const record = attestOrchestratorStart(ctx(f));
    expect(record.executingBytes).toBe(0);
    expect(record.matchesRepo).toBe(false);
    expect(staleOrchestratorDefectLine(record)).toBe(
      "executing orchestrator 0 B ≠ repo 16 B; breakers inactive",
    );
  });
});
