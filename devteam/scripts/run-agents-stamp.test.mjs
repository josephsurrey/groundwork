// F-058 (PROP-32): the merge-time one-line AGENTS.md state stamp.
//
// Covers the stamp seam that the run.mjs merge step uses:
//   * agentsStampLine — the line format (id, short hash, date; optional
//     stage-review segment, omitted rather than invented at merge time);
//   * upsertAgentsStamp — the pure text transform (exactly one stamp line
//     under "## Current state", byte-identical outside it, placed at the
//     section's end so the F-016/F-053 first-line guard in src/docs.test.ts
//     stays green);
//   * stampWorktreeAgentsMd — the file-level apply (scratch-copy AC 1/AC 2,
//     missing-file and missing-heading refusals leave the file untouched);
//   * mergeApprovedFeature — a real temp-repo merge lands the stamp inside
//     the merge commit itself (the --no-commit → stamp → commit sequence).
//
// Node environment (no DOM); the only real I/O is a scratch file / temp git
// repo per test — no queue, state.json, or token API is touched.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { agentsStampLine, STAMP_PREFIX, stampWorktreeAgentsMd, upsertAgentsStamp } from "./lib/agents-stamp.mjs";
import { gitCmd, mergeApprovedFeature } from "./lib/worktree.mjs";

const STAMP = agentsStampLine({ featureId: "F-058", shortHash: "1a2b3c4", date: "2026-12-05" });
const STAMPED = agentsStampLine({ featureId: "F-058", shortHash: "1a2b3c4", date: "2026-12-05", stageReview: "M5 pending" });

// The PROP-32 tests below drive REAL temp repos through spawnSync git (and
// pnpm) children — each blocks this worker's event loop for seconds at a
// time. Under parallel workers the machine's load (F-045 amendment pattern)
// has pushed these past vitest's 15 s default: observed green at 14.5 s,
// timed out at 15 s on the same code (F-062 gate re-verification). 30 s
// keeps the assertions identical and the parallel test gate stable.
// F-063 re-test (2026-12-05): under deeper contention (0.28 GB free RAM,
// sibling dev-team orchestrators live) the same spawnSync children ran
// 91–98 s wall and 5 of these tests were preempted at 30 s on code that
// passed at 8–15 s in the adjacent runs on the same tree — zero assertion
// failures. 120 s bounds a genuine hang while leaving load headroom
// (F-062's own bump precedent, one notch further); assertions untouched.
const GIT_TEST_TIMEOUT = 120000;

// F-064 rework 2 (2026-12-05): the five real-repo tests below block this
// worker's event loop for git-child spans that reach ~5 s apiece under
// sibling-orchestrator load (28f0461 measured 91–98 s wall across the five).
// Vitest streams task updates worker→main over a birpc channel with a fixed
// 5 s timeout: an update in flight when a spawnSync blocks the loop expires
// while the child runs — Node's timers phase fires the expiry BEFORE the
// already-arrived queued response is processed — surfacing as the unhandled
// "[vitest-worker]: Timeout calling onTaskUpdate" that fails the gate with
// every assertion passing (observed live: exactly 1 error per loaded run,
// 83/83 files, 1235 passed; reproduced on devteam/main by the F-064
// tester). A macrotask yield at test start lets the loop run while the
// in-flight response lands and its timer cancels BEFORE the first block.
// Timing-only: no assertion changes (this file's 98a3549/28f0461
// load-stability precedent).
const RPC_SETTLE_MS = 500;
async function settleWorkerRpc() {
  await new Promise((resolve) => setTimeout(resolve, RPC_SETTLE_MS));
}

// Scratch AGENTS.md shaped like the real one (CRLF — the real file's ending):
// PM-maintained prose first, a second section after, no stamp yet.
const SCRATCH_CRLF = [
  "# Groundwork",
  "",
  "## Current state",
  "",
  "State as of 2026-12-04 — M5 complete; stage review PASSED.",
  "Done: M1..M5. Next: M6.",
  "",
  "## Working agreement",
  "",
  "- Gates before proposals.",
  "",
].join("\r\n");
const SCRATCH_LF = SCRATCH_CRLF.replace(/\r\n/g, "\n");
const SCRATCH_CRLF_STAMPED = SCRATCH_CRLF.replace(
  "Done: M1..M5. Next: M6.",
  `Done: M1..M5. Next: M6.\r\n${STAMP}`,
);
const NO_HEADING = "# Groundwork\n\nNo current-state section here.\n";

/** The one stamp line is present exactly once in the text. */
function stampCount(text) {
  return text.split("\n").filter((line) => line.startsWith(STAMP_PREFIX)).length;
}

/** The text with its stamp line(s) removed — for the byte-identity pins. */
function withoutStamps(text) {
  return text
    .split("\n")
    .filter((line) => !line.startsWith(STAMP_PREFIX))
    .join("\n");
}

describe("agentsStampLine (F-058 deliverable 1 format)", () => {
  it("carries the feature id, short hash, and date", () => {
    expect(STAMP).toBe("> Last merge: F-058 @1a2b3c4 2026-12-05");
  });

  it("appends the stage-review status only when one is provided (never invented)", () => {
    expect(STAMPED).toBe("> Last merge: F-058 @1a2b3c4 2026-12-05 | Stage review: M5 pending");
    expect(STAMP).not.toContain("Stage review");
  });
});

describe("upsertAgentsStamp (AC 1: gains/updates exactly one stamp line; AC 2: byte-identical outside it)", () => {
  it("gains exactly one stamp line (no existing stamp)", () => {
    const res = upsertAgentsStamp(SCRATCH_CRLF, STAMP);
    expect(res.ok).toBe(true);
    expect(stampCount(res.text)).toBe(1);
    expect(res.text).toContain(STAMP);
  });

  it("updates the existing stamp in place (still exactly one)", () => {
    const next = agentsStampLine({ featureId: "F-059", shortHash: "9f8e7d6", date: "2026-12-06" });
    const res = upsertAgentsStamp(SCRATCH_CRLF_STAMPED, next);
    expect(res.ok).toBe(true);
    expect(stampCount(res.text)).toBe(1);
    expect(res.text).toContain(next);
    expect(res.text).not.toContain(STAMP);
  });

  it("everything outside the stamp line is byte-identical (AC 2, CRLF)", () => {
    const res = upsertAgentsStamp(SCRATCH_CRLF, STAMP);
    expect(res.ok).toBe(true);
    expect(withoutStamps(res.text)).toBe(withoutStamps(SCRATCH_CRLF));
    expect(res.text.split("\r\n").length).toBe(SCRATCH_CRLF.split("\r\n").length + 1);
  });

  it("everything outside the stamp line is byte-identical (AC 2, LF and already-stamped inputs)", () => {
    const fresh = upsertAgentsStamp(SCRATCH_LF, STAMP);
    const updated = upsertAgentsStamp(SCRATCH_CRLF_STAMPED, STAMP);
    expect(fresh.ok && updated.ok).toBe(true);
    expect(withoutStamps(fresh.text)).toBe(withoutStamps(SCRATCH_LF));
    expect(withoutStamps(updated.text)).toBe(withoutStamps(SCRATCH_CRLF_STAMPED));
  });

  it("sits at the END of the Current-state section — the first non-blank line stays the PM prose (F-016/F-053 guard)", () => {
    const res = upsertAgentsStamp(SCRATCH_CRLF, STAMP);
    const state = res.text.slice(res.text.indexOf("## Current state"));
    const lines = state.split("\r\n");
    const firstNonBlank = lines.slice(1).find((line) => line.trim().length > 0);
    expect(firstNonBlank).toMatch(/^State as of 2026-12-04/);
    // Last non-blank line of the section (the line before "## Working agreement").
    const sectionEnd = lines.findIndex((line, i) => i > 0 && /^## /.test(line));
    expect(lines[sectionEnd - 1]).toBe(STAMP);
  });

  it("refuses when the Current-state heading is missing (no transformed text)", () => {
    const res = upsertAgentsStamp(NO_HEADING, STAMP);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("## Current state");
    expect(res.text).toBeUndefined();
  });

  it("never writes a stamp into a section other than Current state", () => {
    const res = upsertAgentsStamp(SCRATCH_CRLF, STAMP);
    const working = res.text.slice(res.text.indexOf("## Working agreement"));
    expect(working).not.toContain(STAMP_PREFIX);
  });
});

describe("stampWorktreeAgentsMd (AC 1/AC 2 on a scratch copy)", () => {
  const dirs = [];
  function scratchDir(agentsText) {
    const dir = mkdtempSync(join(tmpdir(), "gw-agents-stamp-"));
    dirs.push(dir);
    writeFileSync(join(dir, "AGENTS.md"), agentsText, "utf8");
    return dir;
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("a scratch AGENTS.md gains exactly one stamp line carrying id, hash, and date (AC 1)", () => {
    const dir = scratchDir(SCRATCH_CRLF);
    const res = stampWorktreeAgentsMd(dir, STAMP);
    expect(res.ok && res.changed).toBe(true);
    const after = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(after.split("\n").filter((line) => line.startsWith(STAMP_PREFIX)).map((line) => line.replace(/\r$/, ""))).toEqual([STAMP]);
    expect(after).toMatch(/^> Last merge: F-058 @1a2b3c4 2026-12-05\r?$/m);
  });

  it("a scratch copy with an existing stamp is updated, bytes outside the line identical (AC 2)", () => {
    const dir = scratchDir(SCRATCH_CRLF_STAMPED);
    const next = agentsStampLine({ featureId: "F-059", shortHash: "9f8e7d6", date: "2026-12-06" });
    const res = stampWorktreeAgentsMd(dir, next);
    expect(res.ok && res.changed).toBe(true);
    const after = readFileSync(join(dir, "AGENTS.md"), "utf8");
    expect(withoutStamps(after)).toBe(withoutStamps(SCRATCH_CRLF_STAMPED));
    expect(stampCount(after)).toBe(1);
  });

  it("is idempotent when the stamp line is already current (no write)", () => {
    const dir = scratchDir(SCRATCH_CRLF_STAMPED);
    const res = stampWorktreeAgentsMd(dir, STAMP);
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(false);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(SCRATCH_CRLF_STAMPED);
  });

  it("refuses without writing when the heading is missing or the file absent", () => {
    const dir = scratchDir(NO_HEADING);
    const res = stampWorktreeAgentsMd(dir, STAMP);
    expect(res.ok).toBe(false);
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toBe(NO_HEADING);
    const missing = stampWorktreeAgentsMd(join(dir, "no-such-tree"), STAMP);
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("not found");
    expect(existsSync(join(dir, "no-such-tree", "AGENTS.md"))).toBe(false);
  });
});

describe("mergeApprovedFeature rides the stamp in the merge commit (PROP-32: real temp repo)", () => {
  const dirs = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function initRepo() {
    const repo = mkdtempSync(join(tmpdir(), "gw-agents-merge-"));
    dirs.push(repo);
    expect(gitCmd(repo, ["init"]).ok).toBe(true);
    gitCmd(repo, ["config", "user.name", "gw-test"]);
    gitCmd(repo, ["config", "user.email", "gw-test@example.invalid"]);
    writeFileSync(join(repo, "AGENTS.md"), SCRATCH_CRLF, "utf8");
    writeFileSync(join(repo, "app.txt"), "v1\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "init"]).ok).toBe(true);
    gitCmd(repo, ["checkout", "-b", "devteam/main"]);
    gitCmd(repo, ["checkout", "-b", "devteam/F-058"]);
    writeFileSync(join(repo, "app.txt"), "v2\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "feat: F-058 work"]).ok).toBe(true);
    return repo;
  }

  it("the merge commit itself carries the one stamp line with id, tip hash, and date", async () => {
    await settleWorkerRpc();
    const repo = initRepo();
    const tip = gitCmd(repo, ["rev-parse", "--short", "devteam/F-058"]).out.trim();
    const logs = [];
    const merge = mergeApprovedFeature({ tree: repo }, { id: "F-058", title: "state stamp" }, (line) => logs.push(line));
    expect(merge.ok).toBe(true);
    expect(merge.stamped).toBe(true);

    // The stamp is IN the merge commit (not a follow-up commit).
    const merged = gitCmd(repo, ["show", "devteam/main:AGENTS.md"]).out;
    const expected = agentsStampLine({ featureId: "F-058", shortHash: tip, date: new Date().toISOString().slice(0, 10) });
    expect(stampCount(merged)).toBe(1);
    expect(merged).toContain(expected);

    // The merge commit message is unchanged and the commit is a true merge.
    expect(gitCmd(repo, ["log", "-1", "--format=%s"]).out).toBe("Merge F-058: state stamp");
    expect(gitCmd(repo, ["log", "-1", "--format=%P"]).out.split(" ").length).toBe(2);

    // The merged feature content landed and the tree is clean afterwards.
    expect(gitCmd(repo, ["show", "devteam/main:app.txt"]).out).toBe("v2");
    expect(gitCmd(repo, ["status", "--porcelain"]).out).toBe("");
  }, GIT_TEST_TIMEOUT);

  it("a merge whose AGENTS.md has no Current-state heading still lands (stamp failure is logged, not fatal)", async () => {
    await settleWorkerRpc();
    const repo = mkdtempSync(join(tmpdir(), "gw-agents-merge-"));
    dirs.push(repo);
    expect(gitCmd(repo, ["init"]).ok).toBe(true);
    gitCmd(repo, ["config", "user.name", "gw-test"]);
    gitCmd(repo, ["config", "user.email", "gw-test@example.invalid"]);
    writeFileSync(join(repo, "AGENTS.md"), NO_HEADING, "utf8");
    writeFileSync(join(repo, "app.txt"), "v1\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "init"]).ok).toBe(true);
    gitCmd(repo, ["checkout", "-b", "devteam/main"]);
    gitCmd(repo, ["checkout", "-b", "devteam/F-058"]);
    writeFileSync(join(repo, "app.txt"), "v2\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "feat: F-058 work"]).ok).toBe(true);

    const logs = [];
    const merge = mergeApprovedFeature({ tree: repo }, { id: "F-058", title: "state stamp" }, (line) => logs.push(line));
    expect(merge.ok).toBe(true);
    expect(merge.stamped).toBe(false);
    expect(logs.some((line) => line.includes("state stamp not written"))).toBe(true);
    expect(gitCmd(repo, ["status", "--porcelain"]).out).toBe("");
  }, GIT_TEST_TIMEOUT);
});

// gv-tester adversarial pins (F-058): the paths the feature pins above leave
// open. Two real-repo merge paths (a branch that edits AGENTS.md itself —
// the F-053-checkpoint shape — and both failure aborts under the new
// --no-commit flags) plus three pure-transform boundaries.
describe("gv-tester adversarial pins (F-058)", () => {
  const dirs = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function initRepo(agentsText) {
    const repo = mkdtempSync(join(tmpdir(), "gw-agents-adv-"));
    dirs.push(repo);
    expect(gitCmd(repo, ["init"]).ok).toBe(true);
    gitCmd(repo, ["config", "user.name", "gw-test"]);
    gitCmd(repo, ["config", "user.email", "gw-test@example.invalid"]);
    writeFileSync(join(repo, "AGENTS.md"), agentsText, "utf8");
    writeFileSync(join(repo, "app.txt"), "v1\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "init"]).ok).toBe(true);
    gitCmd(repo, ["checkout", "-b", "devteam/main"]);
    gitCmd(repo, ["checkout", "-b", "devteam/F-058"]);
    return repo;
  }

  it("a feature branch that ALSO edits AGENTS.md prose merges cleanly with exactly one stamp AFTER the (merged) prose", async () => {
    await settleWorkerRpc();
    const repo = initRepo(SCRATCH_CRLF);
    // The checkpoint-feature shape: the branch rewrites the State-as-of prose.
    const branchAgents = SCRATCH_CRLF.replace("State as of 2026-12-04", "State as of 2026-12-06");
    writeFileSync(join(repo, "AGENTS.md"), branchAgents, "utf8");
    writeFileSync(join(repo, "app.txt"), "v2\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "feat: checkpoint prose"]).ok).toBe(true);
    const tip = gitCmd(repo, ["rev-parse", "--short", "devteam/F-058"]).out.trim();

    const merge = mergeApprovedFeature({ tree: repo }, { id: "F-058", title: "prose + stamp" }, () => {});
    expect(merge.ok).toBe(true);
    expect(merge.stamped).toBe(true);

    const agents = gitCmd(repo, ["show", "devteam/main:AGENTS.md"]).out;
    expect(agents).toContain("State as of 2026-12-06"); // the branch's prose landed
    expect(stampCount(agents)).toBe(1);
    expect(agents).toContain(agentsStampLine({ featureId: "F-058", shortHash: tip, date: new Date().toISOString().slice(0, 10) }));
    // The F-016/F-053 first-line guard still holds on the merged file.
    const state = agents.slice(agents.indexOf("## Current state"));
    const firstNonBlank = state.split("\n").slice(1).find((line) => line.trim().length > 0);
    expect(firstNonBlank.trim()).toMatch(/^State as of 2026-12-06/);
    expect(gitCmd(repo, ["status", "--porcelain"]).out).toBe("");
  }, GIT_TEST_TIMEOUT);

  it("a merge CONFLICT aborts cleanly under the new --no-commit flags (no stamp, tree restored)", async () => {
    await settleWorkerRpc();
    const repo = initRepo(SCRATCH_CRLF);
    writeFileSync(join(repo, "app.txt"), "branch\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "feat: branch edit"]).ok).toBe(true);
    gitCmd(repo, ["checkout", "devteam/main"]);
    writeFileSync(join(repo, "app.txt"), "main\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "main edit"]).ok).toBe(true);

    const merge = mergeApprovedFeature({ tree: repo }, { id: "F-058", title: "conflict probe" }, () => {});
    expect(merge.ok).toBe(false);
    expect(merge.error).toContain("Merge conflict (aborted)");
    expect(gitCmd(repo, ["show", "devteam/main:app.txt"]).out).toBe("main"); // pre-merge content
    expect(gitCmd(repo, ["show", "devteam/main:AGENTS.md"]).out).not.toContain(STAMP_PREFIX);
    expect(gitCmd(repo, ["status", "--porcelain"]).out).toBe("");
  }, GIT_TEST_TIMEOUT);

  it("a commit FAILURE after a clean merge aborts the merge (ok:false, HEAD restored, no stamp)", async () => {
    await settleWorkerRpc();
    const repo = initRepo(SCRATCH_CRLF);
    writeFileSync(join(repo, "app.txt"), "v2\n", "utf8");
    gitCmd(repo, ["add", "-A"]);
    expect(gitCmd(repo, ["commit", "-m", "feat: work"]).ok).toBe(true);
    // Deterministic commit failure: a failing pre-commit hook, with the hooks
    // dir OUTSIDE the repo (an untracked dir inside would trip the dirty-
    // worktree refusal — verified separately, that refusal is correct).
    const hooksDir = mkdtempSync(join(tmpdir(), "gw-agents-hooks-"));
    dirs.push(hooksDir);
    writeFileSync(join(hooksDir, "pre-commit"), "#!/bin/sh\nexit 1\n", "utf8");
    gitCmd(repo, ["config", "core.hooksPath", hooksDir.replace(/\\/g, "/")]);

    const logs = [];
    const merge = mergeApprovedFeature({ tree: repo }, { id: "F-058", title: "commit failure" }, (line) => logs.push(line));
    expect(merge.ok).toBe(false);
    expect(merge.error).toContain("Merge commit failed");
    expect(gitCmd(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).out.trim()).toBe("devteam/main");
    expect(gitCmd(repo, ["show", "devteam/main:app.txt"]).out).toBe("v1");
    expect(gitCmd(repo, ["show", "devteam/main:AGENTS.md"]).out).not.toContain(STAMP_PREFIX);
    expect(gitCmd(repo, ["status", "--porcelain"]).out).toBe("");
  }, GIT_TEST_TIMEOUT);

  it("an empty-string stageReview is omitted, not invented (deliverable 1 boundary)", () => {
    expect(agentsStampLine({ featureId: "F-058", shortHash: "1a2b3c4", date: "2026-12-05", stageReview: "" })).toBe(STAMP);
  });

  it("a > Last merge:-prefixed line in ANOTHER section neither suppresses the insert nor gets touched (bounded search)", () => {
    const outside = "# T\r\n\r\n## Current state\r\n\r\nState as of X.\r\n\r\n## Working agreement\r\n\r\n> Last merge: FAKE @x 1\r\n";
    const res = upsertAgentsStamp(outside, STAMP);
    expect(res.ok).toBe(true);
    const working = res.text.slice(res.text.indexOf("## Working agreement"));
    expect(working).toContain("> Last merge: FAKE @x 1"); // untouched
    expect(working).not.toContain(STAMP); // no insert landed there
    expect(stampCount(res.text)).toBe(2); // FAKE + exactly one real stamp
    expect(res.text.slice(res.text.indexOf("## Current state"), res.text.indexOf("## Working agreement"))).toContain(STAMP);
  });

  it("a ### subsection inside Current state does NOT end the section bounds (stamp lands after it, inside)", () => {
    const sub = "# T\n\n## Current state\n\nState as of X.\n\n### Detail\n\nmore.\n";
    const res = upsertAgentsStamp(sub, STAMP);
    expect(res.ok).toBe(true);
    expect(res.text.indexOf(STAMP)).toBeGreaterThan(res.text.indexOf("### Detail"));
    expect(stampCount(res.text)).toBe(1);
  });
});
