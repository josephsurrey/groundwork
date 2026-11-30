// F-005 verification-pass guards: the M1 evidence pack's documentation
// claims, pinned as permanent checks. The verify feature (F-005) confirms
// these by hand once; these tests keep them true afterwards — if a required
// amendment entry, guide step, or text-only guarantee is removed, the suite
// fails instead of the evidence pack silently rotting. F-006 (M1 stage
// checkpoint) updated the AGENTS.md-state and amendment-record pins when the
// documents deliberately moved on (stage review passed, F-006 entry added).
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
  it("design doc Amendment record carries the dated 2026-11-30 entries (F-001 data-layer decision; F-003 rework; F-006 stage checkpoint)", () => {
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

  it("AGENTS.md current state records the M1 stage-review pass and the M2 queue (F-004 AC5, updated by F-006)", () => {
    const agents = read("AGENTS.md");
    // Dated M1-stage-review-passed record (2026-11-30, pm-verdict.json).
    // Whitespace-tolerant: the doc hard-wraps prose mid-phrase.
    expect(agents).toMatch(/M1\s+stage\s+review\s+PASSED/);
    expect(agents).toMatch(/2026-11-30/);
    expect(agents).toMatch(/pm-verdict\.json/);
    // M2 (Quick capture) is named the next milestone and queued F-007..F-012.
    expect(agents).toMatch(/M2\s+\(Quick\s+capture\)/);
    expect(agents).toContain("F-007..F-012");
    // The testing guide pointer stays (F-004 AC5).
    expect(agents).toContain("docs/testing/m1.md");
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
