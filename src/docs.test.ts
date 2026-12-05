// F-005 verification-pass guards: the M1 evidence pack's documentation
// claims, pinned as permanent checks. The verify feature (F-005) confirms
// these by hand once; these tests keep them true afterwards — if a required
// amendment entry, guide step, or text-only guarantee is removed, the suite
// fails instead of the evidence pack silently rotting. F-006 (M1 stage
// checkpoint) updated the AGENTS.md-state and amendment-record pins when the
// documents deliberately moved on (stage review passed, F-006 entry added);
// F-016 (M2 stage checkpoint) did the same for M2 — new dated-stamp state,
// the 2026-12-01 amendment entries, and the m1/m2 guide fixes it discharged;
// F-026 (M3 stage checkpoint) did the same for M3 — the M3-complete
// dated-stamp state and the F-026 2026-12-01 amendment entry (the five F-024
// PM dispositions). m3.md needed no change: its PROP-5 checklist line was
// already in place and the F-024 verdict/test report record no correction.
// F-037 (M4 offline E2E + guide) added the m4 guard below in the same change
// as docs/testing/m4.md itself; the F-037 tester pass added the m4 structural
// completion guard (the m1–m3 'If something goes wrong' section) and the
// first AGENTS.md Amendment-record pin (the dated 2026-12-03 F-037
// double-flush amendment — that section was previously unguarded).
// F-040 (M4 stage checkpoint) did the same for M4 — the M4-complete
// dated-stamp state, the two F-040 2026-12-03 design-doc amendment entries
// (the five F-038 PM dispositions and the PROP-27 coverage-enforcement
// decision), and the F-037 amendment pin moved to its accepted wording
// (F-037 note N-2's same-commit rule). m4.md needed no change: its PROP-5
// checklist line was already in place and the F-038 verdict/test report
// record no m4.md correction.
// F-053 (M5 stage checkpoint, PROP-38) did the same for M5 — the M5-complete
// dated-stamp state (stamp 2026-12-04, M6 next with F-062..F-066 queued), the
// PROP-38 compact-form guard for the amendment record (every entry ≤2 lines
// with a pointer; whole file ≤7168 B), the F-046 ratification pin (the
// "pending gv-pm review" state resolved 2026-12-04), the 2026-12-04
// design-doc M5 checkpoint entries, and the m5.md guard below.
// F-067 (M6 stage checkpoint, PROP-52) did the same for M6 — the M6-complete
// dated-stamp state (stamp 2026-12-06, M7 next after the F-068..F-073 riders),
// the 2026-12-05 design-doc M6 stage-review entry, and the PROP-52 prune
// (superseded amendment entries compacted to one-line pointers).
//
// All assertions are on file text (docs and the repo tree) — no image or PDF
// file is read by these tests (text-only working agreement).
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Repo root, as a file URL (ends with "/"), derived from this file's location. */
const repoRoot = new URL("../", import.meta.url);

const read = (relativePath: string): string =>
  readFileSync(new URL(relativePath, repoRoot), "utf8");

describe("M1 evidence-pack doc guards (F-005)", () => {
  it("design doc Amendment record carries the dated 2026-11-30 entries (F-001 data-layer decision; F-003 rework; F-006 stage checkpoint) and the 2026-12-01 entries (F-016 M2 stage checkpoint)", () => {
    const doc = read("docs/superpowers/specs/2026-11-29-groundwork-design.md");
    const sectionStart = doc.indexOf("## Amendment record");
    expect(sectionStart).toBeGreaterThan(-1);
    const amendments = doc.slice(sectionStart);
    const datedEntries = amendments.match(/^- \*\*2026-11-30\*\*/gm) ?? [];
    expect(datedEntries.length).toBeGreaterThanOrEqual(3);
    // (d) of the first 2026-11-30 entry: the F-001 seam decision. Whitespace
    // is tolerant because the doc hard-wraps prose mid-phrase.
    expect(amendments).toMatch(/Data-layer\s+abstraction\s+decision\s+\(F-001/);
    // The second 2026-11-30 entry: F-003's authorization-source rework.
    expect(amendments).toMatch(/app_metadata\.role/);
    // The third 2026-11-30 entry: the F-006 M1 stage checkpoint — the
    // router supersession, the deploy-list scoping, and the two accepted
    // proposals (live-path coverage; selective gates in the dev loop).
    expect(amendments).toMatch(/F-006,\s+M1\s+stage\s+checkpoint/);
    expect(amendments).toMatch(/PROP-5-supabase-live-path-coverage/);
    expect(amendments).toMatch(/PROP-2-selective-gates-in-dev-loop/);
    // The 2026-12-01 entries (F-016): the five M2 PM dispositions (a)–(e),
    // sourced from F-012's pm-verdict.json, plus the PROP-5 convention.
    const decEntries = amendments.match(/^- \*\*2026-12-01\*\*/gm) ?? [];
    expect(decEntries.length).toBeGreaterThanOrEqual(2);
    expect(amendments).toMatch(/F-016,\s+M2\s+stage\s+checkpoint/);
    expect(amendments).toMatch(/F-012\/pm-verdict\.json/);
    // (a) draft preservation kept as-is, deferred as a product decision.
    expect(amendments).toMatch(/Draft\s+preservation/);
    expect(amendments).toMatch(/deferred\s+as\s+a\s+future\s+product\s+decision/);
    // (b) the geo-readout a11y fix re-targeted to F-017.
    expect(amendments).toMatch(/role="status"/);
    expect(amendments).toMatch(/M3\s+entry\s+feature\s+F-017/);
    // (c) the m1/m2 doc fixes discharged here, by amendment letter.
    expect(amendments).toMatch(/F-011\s+amendment\s+A/);
    expect(amendments).toMatch(/F-011\s+amendment\s+B/);
    // (d) slow-GPS E2E coverage gap accepted; (e) Joseph's async field pass.
    expect(amendments).toMatch(/coverage\s+gap/);
    expect(amendments).toMatch(/human-must-check/);
    // The PROP-5 convention entry: dated stamp + update-before-verdict rule.
    expect(amendments).toMatch(/accepted\s+from\s+proposal\s+PROP-5/);
    expect(amendments).toMatch(
      /updated\s+before\s+the\s+milestone\s+stage-review\s+verdict/,
    );
    // The F-026 (M3 stage checkpoint) 2026-12-01 entry: the five F-024 PM
    // dispositions, sourced from F-024's pm-verdict.json. The record now
    // carries six 2026-12-01 entries (F-016 twice, F-018 twice, F-021, F-026).
    expect(decEntries.length).toBeGreaterThanOrEqual(6);
    expect(amendments).toMatch(/F-026,\s+M3\s+stage\s+checkpoint/);
    expect(amendments).toMatch(/F-024\/pm-verdict\.json/);
    // (a) the mixed-case assignee gap accepted as pinned, then closed the
    // same day by the mandated rider F-025.
    expect(amendments).toMatch(/mixed-case\s+assignee\s+gap/);
    expect(amendments).toMatch(/rider\s+F-025/);
    // (b) the disposition-chain drop: process lesson — riders mandated in PM
    // verdicts are queued by the next planner turn and tracked in
    // queue.json until merged.
    expect(amendments).toMatch(/disposition-chain\s+drop/);
    expect(amendments).toMatch(/queue\.json/);
    // (c) P3 and P4/P5 optional polish / standing risks, no action.
    expect(amendments).toMatch(/optional\s+polish\s+\/\s+standing\s+risks/);
    // (d) the stamp-before-verdict convention applied for M3 as well.
    expect(amendments).toMatch(/applied\s+for\s+M3\s+as\s+well/);
    // (d) chronology, corrected by the F-026 tester pass: the F-024 verify
    // verdict (already written 2026-12-01) preceded the stamp commit
    // (2026-12-02), which in turn precedes the stage-review verdict on this
    // checkpoint. The earlier wording ("the stamp was written before the
    // F-024 stage-review verdict") was chronologically impossible for a
    // stamp that cites that verdict — pinned out below.
    expect(amendments).toMatch(/ahead\s+of\s+the\s+stage-review/);
    expect(amendments).toMatch(/note\s+\(4\)/);
    expect(amendments).not.toMatch(
      /stamp\s+was\s+written\s+before\s+the\s+F-024/,
    );
    // (e) Joseph's standing async real-phone field pass, routine.
    expect(amendments).toMatch(/real-phone\s+HTTPS\s+field\s+pass/);
  });

  it("design doc Amendment record carries the F-040 2026-12-03 entries (M4 stage checkpoint dispositions; PROP-27 coverage decision)", () => {
    const doc = read("docs/superpowers/specs/2026-11-29-groundwork-design.md");
    const sectionStart = doc.indexOf("## Amendment record");
    expect(sectionStart).toBeGreaterThan(-1);
    const amendments = doc.slice(sectionStart);
    // The M4 stage-checkpoint entry: the five F-038 PM dispositions (a)–(e),
    // sourced from F-038's pm-verdict.json (2026-12-02, nextStageOk: true).
    expect(amendments).toMatch(/F-040,\s+M4\s+stage\s+checkpoint/);
    expect(amendments).toMatch(/F-038\/pm-verdict\.json/);
    // (a) the SyncStatus.test.tsx flake: test-side race, closed by rider F-039.
    expect(amendments).toMatch(
      /SyncStatus\.test\.tsx\s+flake/,
    );
    expect(amendments).toMatch(/test-side\s+race,\s+not\s+a\s+product\s+defect/);
    expect(amendments).toMatch(/mandated\s+rider\s+F-039/);
    // (b) the AGENTS.md F-037 entry correction, discharged by this feature.
    expect(amendments).toMatch(
      /discharged\s+by\s+this\s+feature/,
    );
    expect(amendments).toMatch(/F-037\s+note\s+N-2/);
    // (c) the e2e-repo branch note; (d) the optimizer item; (e) the async
    // airplane-mode field pass.
    expect(amendments).toMatch(/e2e\s+repo's\s+branch,\s+not\s+its\s+master/);
    expect(amendments).toMatch(/standing\s+optimizer\s+item/);
    expect(amendments).toMatch(
      /airplane-mode\s+field\s+pass\s+per\s+`docs\/testing\/m4\.md`/,
    );
    // The PROP-27 coverage-enforcement decision (planner call): advisory
    // script, no gate wiring, restated baseline status, standing re-check.
    expect(amendments).toMatch(
      /accepted\s+from\s+proposal\s+PROP-27/,
    );
    expect(amendments).toMatch(/stays\s+\*\*advisory\*\*/);
    expect(amendments).toMatch(/NOT\s+wired\s+into\s+the\s+five/);
    expect(amendments).toMatch(/red-but-advisory/);
    expect(amendments).toMatch(
      /every\s+milestone\s+verification\s+pass/,
    );
    // The recorded measurement and the queued repair feature.
    expect(amendments).toMatch(/77ae823/);
    expect(amendments).toMatch(/92\.62%\s+lines\s+<\s+95%/);
    expect(amendments).toMatch(/F-042\s+is\s+queued\s+to\s+restore/);
  });

  it("m1 manual guide covers steps 1–10, each with an expected result (F-004 AC4)", () => {
    const guide = read("docs/testing/m1.md");
    const stepBodies = guide.split(/\*\*Step \d+ [—–-]/g).slice(1);
    expect(stepBodies.length).toBe(10);
    for (const [index, body] of stepBodies.entries()) {
      expect(body, `guide step ${index + 1} states an expected result`).toContain(
        "Expected:",
      );
    }
  });

  it("m1 manual guide is browser-only: fixture table plus a single start command (F-005 checklist item 4)", () => {
    const guide = read("docs/testing/m1.md");
    // The three fixture accounts a human needs, with the shared dev password.
    expect(guide).toContain("pm@groundwork.test");
    expect(guide).toContain("gardener@groundwork.test");
    expect(guide).toContain("lawn@groundwork.test");
    expect(guide).toContain("groundwork-dev");
    // Start command and address a non-technical human can follow.
    expect(guide).toContain("cmd /c pnpm dev");
    expect(guide).toContain("http://localhost:5173");
    // The phone check section exists (design doc §5 field conditions).
    expect(guide).toContain("## Phone check");
  });

  it("AGENTS.md current state carries the dated stamp, the M6-complete record, and the M7 queue (F-004 AC5, updated by F-006, F-016, F-026, F-040, F-053, and F-067)", () => {
    const agents = read("AGENTS.md");
    const state = agents.slice(agents.indexOf("## Current state"));
    // PROP-5 convention (F-016): the section opens with a dated stamp that
    // records the M6 stage-review pass. Whitespace-tolerant: the doc
    // hard-wraps prose mid-phrase.
    expect(state).toMatch(/State\s+as\s+of\s+2026-12-06/);
    expect(state).toMatch(/M6\s+\(Scheduling\)\s+complete/);
    expect(state).toMatch(/M6\s+stage\s+review\s+PASSED/);
    expect(state).toMatch(/F-066\s+pm-verdict\s+`nextStageOk:\s*true`/);
    // The M1–M5 dated records survive (F-004 AC5), as do the guide pointers.
    expect(state).toMatch(/2026-11-30/);
    expect(state).toMatch(/passed\s+2026-12-01/);
    expect(state).toContain("docs/testing/m1.md");
    expect(state).toContain("docs/testing/m2.md");
    expect(state).toContain("docs/testing/m3.md");
    expect(state).toContain("docs/testing/m4.md");
    expect(state).toContain("docs/testing/m5.md");
    expect(state).toContain("docs/testing/m6.md");
    // The M2–M6 feature ranges stay recorded as done; all infra batches noted.
    expect(state).toContain("F-007..F-012");
    expect(state).toContain("F-021..F-024");
    expect(state).toContain("F-025");
    expect(state).toContain("F-033..F-037");
    expect(state).toContain("F-013..F-015");
    expect(state).toContain("F-018..F-020");
    expect(state).toContain("F-027..F-032");
    expect(state).toContain("F-045..F-050");
    expect(state).toContain("F-041..F-044");
    // M7 (Notifications) is named the next milestone: build features
    // F-074..F-079 after the F-068..F-073 infra riders.
    expect(state).toMatch(/M7\s+\(Notifications\)/);
    expect(state).toContain("F-074..F-079");
    expect(state).toContain("F-068..F-073");
    // Absent-milestone list keeps its forward honesty (no silent promises);
    // with M7 now next, the absent list starts at M8.
    expect(state).toMatch(/reporting\s+\(M8\)/);
  });

  it("AGENTS.md Current state BEGINS with the dated stamp line (F-016 AC2, refreshed by F-026 for M3, F-040 for M4, F-053 for M5, and F-067 for M6)", () => {
    const agents = read("AGENTS.md");
    const state = agents.slice(agents.indexOf("## Current state"));
    // AC2 says the section begins with the dated stamp — the previous pin
    // only proved the stamp appears somewhere in the section. The first
    // non-blank line after the heading must be the stamp itself.
    const firstLine = (state
      .split("\n")
      .slice(1)
      .find((line) => line.trim().length > 0) ?? "").trim();
    expect(firstLine).toMatch(/^State as of 2026-12-06/);
    // The stamp paragraph (everything before the "Done:" record) names
    // the M6-complete + M6-passed record and its F-066 source.
    const stamp = state.split("Done:")[0] ?? "";
    expect(stamp).toMatch(/M6\s+\(Scheduling\)\s+complete/);
    expect(stamp).toMatch(/M6\s+stage\s+review\s+PASSED/);
    expect(stamp).toMatch(/F-066\s+pm-verdict\s+`nextStageOk:\s*true`/);
  });

  it("m1 guide step-4 row-count nit is fixed and the live-adapter-path note is present (F-006 AC3)", () => {
    const guide = read("docs/testing/m1.md");
    // The misleading unconditional row count is gone: the old step 4 claimed
    // a fixed three-row table, which is wrong on a re-used browser profile
    // (F-005 verdict's known first-run-only doc nit).
    expect(guide).not.toMatch(/three\s+starter\s+accounts/);
    // Step 4 now distinguishes a first run from a re-used profile and marks
    // extra rows as expected, not a bug. Split index 4 = step 4 (index 0 is
    // the preamble before step 1). The re-used-profile concept is pinned in
    // the guide's own words ("if you have run this guide before on the same
    // browser profile") — the spec phrases it as "re-used browser profile",
    // not as required verbatim text.
    const step4 = guide.split(/\*\*Step \d+ [—–-]/g)[4];
    expect(step4).toMatch(/first\s+run/);
    expect(step4).toMatch(
      /run\s+this\s+guide\s+before\s+on\s+the\s+same\s+browser\s+profile/,
    );
    expect(step4).toMatch(/not\s+a\s+bug/);
    // Live-adapter-path note (F-006 amendment (c) in plain tester language):
    // the live connection is verified by hand at review time with runtime
    // credentials, never by the automated checks, never written into the
    // project.
    expect(guide).toMatch(/live\s+adapter\s+path/i);
    expect(guide).toMatch(/never\s+by\s+the\s+automated\s+checks/);
    expect(guide).toMatch(/never\s+written\s+into\s+the\s+project/);
  });

  it("m1 guide step 3 reflects the shipped home; the stale pre-M2 notice is gone (F-011 amendment A, discharged by F-016)", () => {
    const guide = read("docs/testing/m1.md");
    // Capture shipped in F-007..F-012, so the pre-M2 "no tasks to show yet
    // (task capture arrives in the next milestone)" notice must not return.
    expect(guide).not.toMatch(/no\s+tasks\s+to\s+show\s+yet/i);
    expect(guide).not.toMatch(
      /task\s+capture\s+arrives\s+in\s+the\s+next\s+milestone/i,
    );
    // Step 3 (split index 3: index 0 is the preamble) now pins the shipped
    // home: Recent captures heading + the list's exact empty-state message,
    // and the staff-wide Capture link alongside Home.
    const step3 = guide.split(/\*\*Step \d+ [—–-]/g)[3];
    expect(step3).toContain("Recent captures");
    // Whitespace-tolerant: the guide hard-wraps the message mid-phrase.
    expect(step3).toMatch(
      /No\s+tasks\s+captured\s+yet\.\s+Use\s+the\s+Capture\s+tab\s+to\s+add\s+the\s+first\s+one\./,
    );
    expect(step3).toMatch(/Home\*\*\s+and\s+\*\*Capture/);
    // Step 7 inherits step 3's shape; its nav tail no longer claims
    // Home-only (amended with F-016's design-doc amendment (c)).
    const step7 = guide.split(/\*\*Step \d+ [—–-]/g)[7];
    expect(step7).toMatch(/only\s+Home\s+and\s+Capture/);
  });

  it("m1 and m2 guides carry the review checklist with the PROP-5 line (F-016)", () => {
    for (const guidePath of ["docs/testing/m1.md", "docs/testing/m2.md"]) {
      const guide = read(guidePath);
      expect(guide).toContain("## Review checklist");
      expect(guide).toMatch(/AGENTS\.md/);
      expect(guide).toMatch(
        /before\s+writing\s+the\s+stage-review\s+verdict/i,
      );
      expect(guide).toMatch(/PROP-5/);
    }
  });
});

describe("M2 manual testing guide doc guard (F-011)", () => {
  it("m2 guide exists with the m1-mirroring structure and the required sections", () => {
    const guide = read("docs/testing/m2.md");
    // The section structure deliverable 3 requires.
    expect(guide).toContain("## Before you start");
    expect(guide).toContain("## Start the app");
    expect(guide).toContain("## Capture steps on the phone");
    expect(guide).toContain("## The 30-second check");
    expect(guide).toContain("## Recent-captures list");
    expect(guide).toContain("## Signed-out and role gating");
    expect(guide).toContain("## Human must-check");
  });

  it("m2 guide steps 1–10 each state an expected result", () => {
    const guide = read("docs/testing/m2.md");
    const stepBodies = guide.split(/\*\*Step \d+ [—–-]/g).slice(1);
    expect(stepBodies.length).toBe(10);
    for (const [index, body] of stepBodies.entries()) {
      expect(body, `guide step ${index + 1} states an expected result`).toContain(
        "Expected:",
      );
    }
  });

  it("m2 guide covers the field realities: fixtures, photo cap, GPS paths, 30s loop, HTTPS, offline note", () => {
    const guide = read("docs/testing/m2.md");
    // Fixture sign-in and start command a non-technical human can follow.
    expect(guide).toContain("gardener@groundwork.test");
    expect(guide).toContain("groundwork-dev");
    expect(guide).toContain("cmd /c pnpm dev");
    expect(guide).toContain("http://localhost:5173");
    // Live-adapter note (F-006 amendment (c)), same wording family as m1.md.
    expect(guide).toMatch(/live\s+adapter\s+path/i);
    expect(guide).toMatch(/never\s+by\s+the\s+automated\s+checks/);
    expect(guide).toMatch(/never\s+written\s+into\s+the\s+project/);
    // Photo limit (§6 Volume row: 1–2 photos) and the GPS grant AND deny
    // paths, plus the manual location note fallback.
    expect(guide).toMatch(/Attach at most 2 photos/);
    expect(guide).toMatch(/deny/i);
    expect(guide).toContain("By the sunroom gate");
    // The 30-second repeat-capture loop (§2 goal 1).
    expect(guide).toContain("Capture another");
    expect(guide).toMatch(/30\s+seconds/);
    // Recent-captures list expectations: empty state, newest first.
    expect(guide).toContain("No tasks captured yet");
    expect(guide).toMatch(/newest\s+first/i);
    // Human must-check: geolocation and camera are secure-context (§5), and
    // offline capture arrives in M4.
    expect(guide).toMatch(/plain\s+HTTP/i);
    expect(guide).toMatch(/HTTPS/);
    expect(guide).toMatch(/M4/);
    // F-011 amendment B (discharged by F-016): stub tasks live only for the
    // current browser session and do not survive a reload, so the human's
    // field pass never misreads the honest empty state as data loss.
    expect(guide).toMatch(/current\s+browser\s+session/i);
    expect(guide).toMatch(/do\s+not\s+survive\s+a\s+page\s+reload/i);
  });
});

describe("M3 manual testing guide doc guard (F-023)", () => {
  it("m3 guide exists with the m1/m2-mirroring structure and the required sections", () => {
    const guide = read("docs/testing/m3.md");
    expect(guide).toContain("## Before you start");
    expect(guide).toContain("## Start the app");
    expect(guide).toContain("## Board walkthrough");
    expect(guide).toContain("## The 30-second check");
    expect(guide).toContain("## Gates and E2E");
    expect(guide).toContain("## Signed-out and role gating");
    expect(guide).toContain("## Human must-check");
    expect(guide).toContain("## Review checklist");
  });

  it("m3 guide steps 1–10 each state an expected result", () => {
    const guide = read("docs/testing/m3.md");
    const stepBodies = guide.split(/\*\*Step \d+ [—–-]/g).slice(1);
    expect(stepBodies.length).toBe(10);
    for (const [index, body] of stepBodies.entries()) {
      expect(body, `guide step ${index + 1} states an expected result`).toContain(
        "Expected:",
      );
    }
  });

  it("m3 guide covers the M3 scope: board, claim/assign/complete, history/evidence, tags", () => {
    const guide = read("docs/testing/m3.md");
    // Milestone scope in the tester's words, each pinned.
    expect(guide).toMatch(/task\s+board/i);
    expect(guide).toContain("Claim");
    expect(guide).toContain("Assign");
    expect(guide).toContain("Complete");
    expect(guide).toMatch(/history/i);
    expect(guide).toMatch(/evidence/i);
    expect(guide).toMatch(/tag/i);
    // §7.17 correct-forward: no deletion anywhere, prior history stays.
    expect(guide).toMatch(/no\s+delete\s+button/i);
    expect(guide).toMatch(/oldest\s+first/i);
    // §7.5/D2: completion photo encouraged but not blocking; the completion
    // record (who marked it done) is mandatory and displayed.
    expect(guide).toMatch(/encouraged,\s+never\s+required/i);
    expect(guide).toMatch(/who\s+marked\s+it\s+done/i);
    // Resident fields (§7.7): unit + Lumin reference; name only when set.
    expect(guide).toContain("Lumin reference");
    expect(guide).toMatch(/only\s+when\s+it\s+was\s+typed/i);
  });

  it("m3 guide carries fixtures, gates, E2E instructions, the PROP-5 checklist line, and the human-must-check list", () => {
    const guide = read("docs/testing/m3.md");
    // Fixture sign-ins and start command a non-technical human can follow.
    expect(guide).toContain("pm@groundwork.test");
    expect(guide).toContain("gardener@groundwork.test");
    expect(guide).toContain("lawn@groundwork.test");
    expect(guide).toContain("groundwork-dev");
    expect(guide).toContain("cmd /c pnpm dev");
    expect(guide).toContain("http://localhost:5173");
    // All five gates, named, plus the E2E harness invocation shape.
    for (const gate of ["lint", "typecheck", "test", "secret-scan", "smoke"]) {
      expect(guide).toContain(`cmd /c pnpm ${gate}`);
    }
    expect(guide).toContain("devteam");
    expect(guide).toMatch(/E2E\s+PASSED/);
    // Live-adapter note (F-006 amendment (c)), same wording family as m1/m2.
    expect(guide).toMatch(/live\s+adapter\s+path/i);
    expect(guide).toMatch(/never\s+by\s+the\s+automated\s+checks/);
    expect(guide).toMatch(/never\s+written\s+into\s+the\s+project/);
    // Stub data lifetime (the m2 honesty note, carried forward).
    expect(guide).toMatch(/current\s+browser\s+session/i);
    expect(guide).toMatch(/do\s+not\s+survive\s+a\s+page\s+reload/i);
    // The PROP-5 checklist line (AGENTS.md working agreement).
    expect(guide).toMatch(/AGENTS\.md/);
    expect(guide).toMatch(
      /update\s+AGENTS\.md\s+"Current\s+state"\s+before\s+writing\s+the\s+stage-review\s+verdict/i,
    );
    expect(guide).toMatch(/PROP-5/);
    // Human must-check: real-phone field pass — camera/GPS/completion photo
    // over HTTPS, and 360px ergonomics.
    expect(guide).toMatch(/HTTPS/);
    expect(guide).toMatch(/plain\s+HTTP/i);
    expect(guide).toMatch(/GPS/i);
    expect(guide).toMatch(/completion\s+photo/i);
    expect(guide).toMatch(/360/);
  });
});

describe("M4 manual testing guide doc guard (F-037)", () => {
  it("m4 guide exists with the m1/m2/m3-mirroring structure and the required sections", () => {
    const guide = read("docs/testing/m4.md");
    expect(guide).toContain("## Before you start");
    expect(guide).toContain("## Start the app");
    expect(guide).toContain("## Offline walkthrough (stub mode)");
    expect(guide).toContain("## The 30-second check");
    expect(guide).toContain("## When a sync fails or is refused");
    expect(guide).toContain("## Service-worker updates");
    expect(guide).toContain("## Gates and E2E");
    expect(guide).toContain("## Human must-check");
    expect(guide).toContain("## Review checklist");
  });

  it("m4 guide steps 1–10 each state an expected result", () => {
    const guide = read("docs/testing/m4.md");
    const stepBodies = guide.split(/\*\*Step \d+ [—–-]/g).slice(1);
    expect(stepBodies.length).toBe(10);
    for (const [index, body] of stepBodies.entries()) {
      expect(body, `guide step ${index + 1} states an expected result`).toContain(
        "Expected:",
      );
    }
  });

  it("m4 walkthrough matches actual stub behavior: exact panel, confirmation, and marker wording", () => {
    const guide = read("docs/testing/m4.md");
    // The panel's exact resolved strings (F-036's read-model copy over the
    // F-033/F-035 seam). Whitespace-tolerant: the guide hard-wraps prose
    // mid-phrase, exactly like the design doc.
    expect(guide).toMatch(/Online\s+—\s+all\s+changes\s+synced\./);
    expect(guide).toMatch(/Offline\s+—\s+all\s+changes\s+synced\./);
    expect(guide).toMatch(/Offline\s+—\s+1\s+task\s+waiting\s+to\s+sync\./);
    expect(guide).toMatch(/Offline\s+—\s+2\s+tasks\s+waiting\s+to\s+sync\./);
    // The queued-capture confirmation: the OFFLINE_QUEUED_NOTICE constant's
    // exact text (asserted by the unit tests and the E2E scenario too).
    expect(guide).toMatch(
      /Saved\s+on\s+this\s+device\s+—\s+will\s+sync\s+when\s+back\s+online\./,
    );
    expect(guide).toMatch(/1\s+task\s+waiting\s+to\s+sync\./);
    expect(guide).toMatch(/2\s+tasks\s+waiting\s+to\s+sync\./);
    // The recent-list marker and the retry control.
    expect(guide).toContain("Waiting to sync");
    expect(guide).toContain("Retry sync");
    // The behavior the walkthrough pins: the offline retry is a safe no-op,
    // the reconnect flush needs no reload and no tap, and the synced task
    // lands exactly once, never duplicated.
    expect(guide).toMatch(/Retrying\s+with\s+no\s+connection\s+is\s+safe/);
    expect(guide).toMatch(/The\s+sync\s+happens\s+by\s+itself;\s+no\s+reload/);
    expect(guide).toMatch(/never\s+creates\s+a\s+duplicate\s+row/);
  });

  it("m4 guide covers the failure/refusal surfaces with F-035's correct-forward rule, honestly scoped to the stub", () => {
    const guide = read("docs/testing/m4.md");
    // The failed surface's exact marker text (the F-036 panel copy).
    expect(guide).toMatch(/1\s+change\s+failed\s+to\s+sync:/);
    expect(guide).toMatch(/2\s+changes\s+failed\s+to\s+sync:/);
    // F-035 correct-forward: the refusal is recorded, never deleted, and the
    // task history keeps the attempt visible (divergence shows in detail).
    expect(guide).toMatch(/recorded,\s+never\s+deleted/);
    expect(guide).toMatch(/keeps\s+the\s+attempt\s+visible/);
    // Honest stub scoping: neither surface is forceable by tapping in stub
    // mode (the simulated backend never loses a write) — the guide says so
    // instead of promising an impossible demonstration.
    expect(guide).toMatch(
      /you\s+cannot\s+force\s+either\s+of\s+these\s+by\s+tapping/,
    );
    expect(guide).toMatch(/never\s+appear\s+in\s+stub\s+mode/);
  });

  it("m4 guide covers the service-worker update behavior: production-build-only shell, self-refresh, hard reload", () => {
    const guide = read("docs/testing/m4.md");
    // The offline shell exists only in the production build; the dev server
    // has no service worker (sw-register.ts gates on import.meta.env.PROD).
    expect(guide).toMatch(/production\s+build/);
    expect(guide).toMatch(/has\s+no\s+service\s+worker/);
    // Update behavior: the worker refreshes on the next load, the open page
    // keeps its old copy until reload, and old caches are deleted.
    expect(guide).toMatch(/old\s+cached\s+copies\s+are\s+deleted/);
    expect(guide).toMatch(/until\s+you\s+reload/);
    // Hard-reload guidance.
    expect(guide).toMatch(/hard\s+reload/i);
    expect(guide).toContain("Ctrl+Shift+R");
  });

  it("m4 guide carries fixtures, gates, E2E instructions, the live-adapter and stub-lifetime notes, and the PROP-5 checklist line", () => {
    const guide = read("docs/testing/m4.md");
    // Fixture sign-ins and start command a non-technical human can follow.
    expect(guide).toContain("pm@groundwork.test");
    expect(guide).toContain("gardener@groundwork.test");
    expect(guide).toContain("lawn@groundwork.test");
    expect(guide).toContain("groundwork-dev");
    expect(guide).toContain("cmd /c pnpm dev");
    expect(guide).toContain("http://localhost:5173");
    // All five gates, named, plus the E2E harness invocation shape.
    for (const gate of ["lint", "typecheck", "test", "secret-scan", "smoke"]) {
      expect(guide).toContain(`cmd /c pnpm ${gate}`);
    }
    expect(guide).toContain("devteam");
    expect(guide).toMatch(/E2E\s+PASSED/);
    // Live-adapter note (F-006 amendment (c)), same wording family as m1-m3.
    expect(guide).toMatch(/live\s+adapter\s+path/i);
    expect(guide).toMatch(/never\s+by\s+the\s+automated\s+checks/);
    expect(guide).toMatch(/never\s+written\s+into\s+the\s+project/);
    // Stub data lifetime (the m2/m3 honesty note), extended for the offline
    // outbox: queued work is session-bound in stub mode too.
    expect(guide).toMatch(/current\s+browser\s+session/i);
    expect(guide).toMatch(/do\s+not\s+survive\s+a\s+page\s+reload/i);
    // The PROP-5 checklist line (AGENTS.md working agreement).
    expect(guide).toMatch(/AGENTS\.md/);
    expect(guide).toMatch(
      /update\s+AGENTS\.md\s+"Current\s+state"\s+before\s+writing\s+the\s+stage-review\s+verdict/i,
    );
    expect(guide).toMatch(/PROP-5/);
  });

  it("m4 human-must-check pins Joseph's real-phone airplane-mode field pass (§7.13 async, routine)", () => {
    const guide = read("docs/testing/m4.md");
    // Airplane-mode field pass: camera + GPS offline, reconnect, verify sync.
    expect(guide).toMatch(/airplane[-\s]mode/i);
    expect(guide).toContain("phone camera");
    expect(guide).toContain("Use my location");
    // Reconnect on variable coverage + the field-coverage patterns note for
    // later sync tuning (§10.3).
    expect(guide).toMatch(/variable\s+coverage/i);
    expect(guide).toMatch(/weak-signal/i);
    expect(guide).toMatch(/field-coverage\s+patterns/);
    // Routine, not a blocker.
    expect(guide).toMatch(/routine,\s+not\s+a\s+blocker/);
  });

  it("m4 guide mirrors the m1–m3 structure: the 'If something goes wrong' section exists with the stub-lifetime and dev-server honesty notes (F-037 tester guard)", () => {
    const guide = read("docs/testing/m4.md");
    // m1, m2, and m3 all close with this section; the m4 guard above asserts
    // the other nine headings but not this one — pinned here so the
    // structural mirroring stays complete.
    expect(guide).toContain("## If something goes wrong");
    // The section's two honesty notes: the stub's session-bound queued work
    // (a vanishing task after a reload is the stub lifetime, not data loss)
    // and the dev-server's SW-less reload behavior.
    expect(guide).toMatch(/the\s+stub's\s+session\s+lifetime/i);
    expect(guide).toMatch(
      /no\s+service\s+worker\s+there/i,
    );
    // The recovery ladder: retry after a beat, then reload once online.
    expect(guide).toMatch(/tap\s+\*\*Retry\s+sync\*\*/i);
  });

  it("AGENTS.md amendment record carries the dated 2026-12-03 F-037 double-flush amendment (disclosed deviation pinned per the working agreement)", () => {
    const agents = read("AGENTS.md");
    const sectionStart = agents.indexOf("## Amendment record");
    expect(sectionStart).toBeGreaterThan(-1);
    const amendments = agents.slice(sectionStart);
    // The dated entry exists — the working agreement requires deviations to
    // be recorded as dated amendment entries, never as silent edits.
    expect(amendments).toMatch(/2026-12-03\s+—\s+F-037\s+\(deliverable\s+1c\)/);
    // What it discloses: the double-flush trigger mechanism (the browser's
    // own reconnection events through the seam's window listeners), why two
    // Retry-sync taps cannot stage it, and the exact scenario + commit.
    expect(amendments).toMatch(
      /double-flush\s+trigger\s+mechanism/i,
    );
    expect(amendments).toMatch(/offline-double-flush\.mjs/);
    expect(amendments).toMatch(/0fb1093/);
    expect(amendments).toMatch(/window\s+listeners/);
    expect(amendments).toMatch(/onChange\s+fires\s+per\s+transition/);
    // The F-036 rule it cites: mid-session context-level emulation, restored
    // in a finally; no offline page load (the F-034 dead-origin rule not used).
    expect(amendments).toMatch(/context-level,\s+mid-session/);
    expect(amendments).toMatch(/restored\s+in\s+a\s+finally/);
    // The record's state: flagged by the builder, accepted by gv-pm at the
    // F-037 PM verdict — the F-040 checkpoint resolved the entry's
    // "pending gv-pm review" state in this same commit (F-037 note N-2
    // requires the guard and the text to move together, so this assertion
    // pins the accepted wording, not the old pending one).
    expect(amendments).toMatch(/Flagged\s+by\s+gv-builder/);
    expect(amendments).toMatch(
      /accepted\s+by\s+gv-pm\s+\(PM\s+verdict,\s+F-037\)/,
    );
  });
});

describe("M5 stage checkpoint doc guards (F-053)", () => {
  const agents = read("AGENTS.md");
  const amendmentStart = agents.indexOf("## Amendment record");
  const amendments = agents.slice(amendmentStart);

  it("PROP-38: every amendment-record entry is ≤2 physical lines and carries a pointer to a full-narrative artifact (AC 2)", () => {
    expect(amendmentStart).toBeGreaterThan(-1);
    // Reassemble entries: a new entry starts at a "- **" bullet; its wrapped
    // continuation lines belong to the same entry. Preamble lines before the
    // first bullet are not entries.
    const entries = agents
      .slice(amendmentStart)
      .split("\n")
      .reduce<{ lines: number; text: string }[]>((acc, line) => {
        if (line.startsWith("- **")) acc.push({ lines: 1, text: line });
        else if (acc.length > 0 && line.trim().length > 0) {
          acc[acc.length - 1].lines += 1;
          acc[acc.length - 1].text += `\n${line}`;
        }
        return acc;
      }, []);
    expect(entries.length).toBeGreaterThanOrEqual(18);
    for (const entry of entries) {
      expect(entry.lines, entry.text).toBeLessThanOrEqual(2);
      // A pointer: an explicit artifact path or a 7-hex commit hash.
      expect(entry.text, entry.text).toMatch(
        /(features\/F-\d+|devteam\/|docs\/|src\/|pm-verdict|INDEX\.md|[0-9a-f]{7})/,
      );
    }
  });

  it("PROP-38: worktree AGENTS.md stays ≤12288 B of content (re-pinned 2026-12-05 for the F-063 ratification transcription; was PROP-40's ~10 KB budget)", () => {
    // Measured on line-ending-normalized bytes: this checkout is LF, but
    // core.autocrlf=true (no .gitattributes) rewrites the file to CRLF on a
    // future checkout, inflating the raw disk size by one byte per line —
    // the PROP-38 budget is about content, not checkout line endings.
    // (AC 4's Get-Item measure on this LF checkout is the same number.)
    // Normalization removes one byte (0x0D) per CRLF pair; the file carries
    // no lone CRs.
    // F-054 tester re-pin (2026-12-04): the original pin (≤7168 B, the
    // F-053 checkpoint size) left 15 B of headroom, so the working
    // agreement's mandatory dated amendment append could never fit — any
    // entry breached it. The guard's own comment names the regrow path:
    // PROP-40's ~10 KB threshold "applies only if the record regrows", and
    // the record regrew with F-054's mandated AC-4 entry (7153 → 7463 B).
    // Pinned at PROP-40's documented budget so the record stays appendable
    // and the guard still bites (7.46 KB today; silent doubling fails).
    // Flagged for gv-pm review. → features/F-054/test-report.md
    // F-063 rework re-pin (2026-12-05): the PM's mandated transcription of
    // the five F-063 ratifications could not fit the 183 B of headroom left
    // at 10057 B (the F-054 precedent: re-pin when a mandated amendment
    // append cannot fit). Re-pinned at 12 KB so M6's remaining features
    // (F-064..F-066: proposals, E2E scenarios, m6 guide + stage-review
    // entries) keep append room and the guard still bites (11.2 KB today;
    // silent doubling fails). Flagged for gv-pm review.
    // → features/F-063/build-report.md
    const raw = readFileSync(new URL("AGENTS.md", repoRoot));
    let crBytes = 0;
    for (const byte of raw) if (byte === 13) crBytes += 1;
    expect(raw.length - crBytes).toBeLessThanOrEqual(12288);
  });

  it("the five F-053 checkpoint entries (a)-(e) are present, dated 2026-12-04, and the F-046 entry's 'pending gv-pm review' state is resolved (AC 2, AC 3)", () => {
    // (a) F-046 ratification transcription; AC 3: a dated entry records it.
    expect(amendments).toMatch(/2026-12-04\s+—\s+F-046\s+ratification/);
    expect(amendments).toMatch(/RATIFIED\s+2026-12-04\s+—\s+see\s+F-050/);
    // (b) F-049 pm-verdict ratifications transcribed (suite consolidation +
    // the e2e helper-reconciliation commit).
    expect(amendments).toMatch(/F-049\s+ratifications\s+transcribed/);
    expect(amendments).toMatch(/suite\s+consolidation/);
    expect(amendments).toMatch(/67fedd0/);
    // (c) the F-050 record-keeping note; (d) the PROP-17 team-side line;
    // (e) the amendment-record trim announcement itself.
    expect(amendments).toMatch(/F-050\s+M5\s+stage-review\s+record/);
    expect(amendments).toMatch(/2026-12-04\s+—\s+PROP-17\s+\(team-side\)/);
    expect(amendments).toMatch(/2026-12-04\s+—\s+PROP-38/);
    // AC 3, negative half: the F-046 entry no longer stands pending.
    expect(amendments).not.toMatch(/F-046 \(E2E\)[^*]*pending gv-pm review/);
  });

  it("design doc amendment record carries the dated 2026-12-04 M5 checkpoint entries (AC 5: the F-050 stage pass + the F-045 design-doc-relevant ratifications; the F-047 entry's pending flag is resolved)", () => {
    const doc = read("docs/superpowers/specs/2026-11-29-groundwork-design.md");
    const sectionStart = doc.indexOf("## Amendment record");
    expect(sectionStart).toBeGreaterThan(-1);
    const designAmendments = doc.slice(sectionStart);
    expect(designAmendments).toMatch(
      /2026-12-04\s+—\s+\(F-050,\s+M5\s+stage\s+review\)/,
    );
    expect(designAmendments).toMatch(
      /2026-12-04\s+—\s+\(F-045,\s+M5\s+zones\s+seam\)/,
    );
    expect(designAmendments).toMatch(/features\/F-050\/pm-verdict\.json/);
    expect(designAmendments).toMatch(/features\/F-045\//);
    // The F-047 image-only entry no longer stands pending, and the mojibake
    // in its em-dashes and section signs is repaired.
    expect(designAmendments).toMatch(
      /RATIFIED\s+2026-12-04\s+—\s+see\s+features\/F-047\/pm-verdict\.json/,
    );
    expect(designAmendments).not.toMatch(/Â§|â€/);
  });
});

describe("M5 manual testing guide doc guard (F-053)", () => {
  it("m5.md covers the delivered M5 surfaces with the confirmed UI texts and keeps the stub-honesty notes (AC 6)", () => {
    const guide = read("docs/testing/m5.md");
    for (const heading of [
      "## Before you start",
      "## Part A — Zones as the property manager (Pat)",
      "## Part B — The map screen: attribution, tiles, view-only",
      "## Part C — The map-image overlay (Pat)",
      "## Part D — Putting a task in a zone (capture + assignment)",
      "## When something looks wrong",
      "## Gates and E2E",
      "## Human must-check",
      "## Review checklist (for the team)",
    ]) {
      expect(guide).toContain(heading);
    }
    // The step confirmations quoted in the guide are the shipped UI texts
    // (MapScreen.tsx / CaptureScreen.tsx, pinned by their unit tests).
    expect(guide).toContain("Zone saved");
    expect(guide).toContain("Villa saved");
    expect(guide).toContain("Zone updated");
    expect(guide).toContain("Map overlay uploaded");
    expect(guide).toContain("Suggested: Bowling green");
    expect(guide).toContain("Map tiles unavailable");
    // The ratified F-047 decision: overlays are image-only, PDF refused with
    // the visible message (src/data/overlay-types.ts).
    expect(guide).toContain("PNG, JPEG or WebP");
    // Stub honesty: zones are session-only; the overlay survives a reload.
    expect(guide).toMatch(/do\s+not\s+survive\s+a\s+page\s+reload/);
    expect(guide).toMatch(/overlay\s+does\s+survive\s+a\s+reload/);
    // The retired-zone correct-forward invariant from the user side (E2E
    // capture-zone-retired-excluded): a retired zone stops being offered in
    // the capture picker.
    expect(guide).toMatch(
      /retired\s+zone\s+is\s+no\s+longer\s+offered\s+in\s+the\s+capture\s+picker/,
    );
  });

  it("m5.md keeps its human-must-check field pass: the five async items listed for Joseph (F-050 verdict note 5, the §7.13 routine)", () => {
    const guide = read("docs/testing/m5.md");
    expect(guide.indexOf("## Human must-check")).toBeGreaterThan(-1);
    const section = guide.slice(guide.indexOf("## Human must-check"));
    for (const item of [
      "GPS suggestion on a real phone",
      "Real satellite tiles on the phone",
      "Tile failure in the field",
      "Overlay with a real plan photo",
      "Offline capture-with-zone field pass",
    ]) {
      expect(section).toContain(item);
    }
    // Routine, not a blocker.
    expect(section).toMatch(/routine,\s*not\s+a\s+blocker/);
  });
});

describe("text-only repo guard (F-005 checklist item 9, static aspect)", () => {
  // Image and PDF extensions — the file types the text-only working
  // agreement forbids agents to add or read. An SVG is an image file.
  const BANNED = /\.(png|jpe?g|gif|webp|ico|bmp|avif|tiff?|svg|pdf)$/i;
  const SKIP_DIRS = new Set([
    "node_modules",
    "dist",
    "devteam", // orchestrator runtime dir; untracked (see .gitignore)
  ]);

  function walk(dir: URL): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue; // .git, .superpowers, …
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        found.push(...walk(new URL(`${entry.name}/`, dir)));
      } else if (entry.isFile() && BANNED.test(entry.name)) {
        found.push(new URL(entry.name, dir).href);
      }
      // Symlinks (entry.isSymbolicLink()) are skipped: a linked tree is not a
      // committed file.
    }
    return found;
  }

  it("tracks no image or PDF files anywhere in the repo tree", () => {
    expect(walk(repoRoot)).toEqual([]);
  });
});
