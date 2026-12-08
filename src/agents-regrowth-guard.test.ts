import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-073 (PROP-56): the PROP-38 AGENTS.md byte cap (≤7168 → ≤10240 → ≤12288 B
// across F-054/F-063 re-pins) churned on every mandated amendment append. The
// invariant the cap was approximating is structural, not a magic byte count:
//
//   the file may grow only via amendment-record appends, and growth beyond a
//   bounded delta per merge fails.
//
// The guard therefore compares the working AGENTS.md against its merge base
// with devteam/main (the point this branch split from — "per merge") and
// enforces, on CR-normalized UTF-8 bytes (the PROP-38 measure: content, not
// checkout line endings):
//
//   * the amendment-record portion grew by at most MAX_RECORD_GROWTH_BYTES
//     (room for a milestone's ratification transcription; silent doubling
//     fails);
//   * the body (everything before the record) grew by at most
//     MAX_BODY_GROWTH_BYTES (a stage re-stamp like F-067's rewrites a similar
//     amount of Current-state text and passes; ballooning the body fails);
//   * every record entry (the F-053 ≤2-physical-lines reduce) is at most
//     MAX_ENTRY_BYTES — a junk dump entry fails even when the count of
//     entries stays small.
//
// The old cap's bite (silent doubling fails) is preserved by the per-merge
// deltas; the churn is gone because a benign append raises the allowed
// budget with it instead of exhausting a fixed ceiling.
//
// The checker is pure and fixture-driven: the violation/benign scenarios
// below run it against synthetic before/after pairs, so the mutation
// evidence (F-066 convention) lives in the suite, not only in the build
// report. Real-repo assertions stay on file text and git output — no image
// or PDF file is read (text-only working agreement).

/** Body growth allowed per merge (F-067-class re-stamps rewrite ~2 KB). */
const MAX_BODY_GROWTH_BYTES = 2048;
/** Record growth allowed per merge (~9 typical entries; today's whole
 * record is ~9 KB, so a silent doubling breaches it several times over). */
const MAX_RECORD_GROWTH_BYTES = 3072;
/** Per-entry ceiling (observed max entry 484 B; the F-053 guard already
 * caps entries at 2 physical lines). */
const MAX_ENTRY_BYTES = 768;

const AMENDMENT_HEADER = "## Amendment record";

/** CR-normalized UTF-8 byte length — the PROP-38 content measure. */
function contentBytes(text: string): number {
  return new TextEncoder().encode(text.replaceAll("\r", "")).length;
}

function splitAgents(text: string): { body: string; record: string } {
  const start = text.indexOf(AMENDMENT_HEADER);
  if (start < 0) return { body: text, record: "" };
  return { body: text.slice(0, start), record: text.slice(start) };
}

/** The F-053 entry reassembly: a new entry starts at a "- **" bullet; its
 * wrapped continuation lines belong to the same entry. */
function parseEntries(record: string): string[] {
  return record
    .split("\n")
    .reduce<string[]>((acc, line) => {
      if (line.startsWith("- **")) acc.push(line);
      else if (acc.length > 0 && line.trim().length > 0) {
        acc[acc.length - 1] += `\n${line}`;
      }
      return acc;
    }, []);
}

function regrowthViolations(
  base: string,
  now: string,
): string[] {
  const violations: string[] = [];
  const before = splitAgents(base);
  const after = splitAgents(now);
  const bodyGrowth = contentBytes(after.body) - contentBytes(before.body);
  const recordGrowth =
    contentBytes(after.record) - contentBytes(before.record);
  if (bodyGrowth > MAX_BODY_GROWTH_BYTES) {
    violations.push(
      `AGENTS.md body grew ${bodyGrowth} B this merge (cap ${MAX_BODY_GROWTH_BYTES} B): ` +
        "the file may grow only via amendment-record appends; a body rewrite " +
        "of this size needs gv-pm review, not a silent merge",
    );
  }
  if (recordGrowth > MAX_RECORD_GROWTH_BYTES) {
    violations.push(
      `AGENTS.md amendment record grew ${recordGrowth} B this merge ` +
        `(cap ${MAX_RECORD_GROWTH_BYTES} B): append entries incrementally or ` +
        "compact superseded ones (PROP-52), never bulk-dump the record",
    );
  }
  for (const entry of parseEntries(after.record)) {
    const size = contentBytes(entry);
    if (size > MAX_ENTRY_BYTES) {
      violations.push(
        `amendment-record entry is ${size} B (cap ${MAX_ENTRY_BYTES} B): ` +
          "keep entries compact (≤2 lines, one-line pointers per PROP-38) — " +
          `offending entry starts: ${entry.slice(0, 80)}`,
      );
    }
  }
  return violations;
}

/** The merge-base AGENTS.md: what this branch's merge would change relative
 * to. On devteam/main itself the merge base is HEAD, so the deltas are 0. */
function mergeBaseAgents(): string {
  const mb = spawnSync(
    "git",
    ["merge-base", "HEAD", "devteam/main"],
    { encoding: "utf8", timeout: 30_000, windowsHide: true },
  );
  expect(mb.status, `git merge-base failed: ${mb.stderr}`).toBe(0);
  const sha = mb.stdout.trim();
  const shown = spawnSync("git", ["show", `${sha}:AGENTS.md`], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  expect(shown.status, `git show ${sha}:AGENTS.md failed: ${shown.stderr}`).toBe(0);
  return shown.stdout;
}

describe("AGENTS.md structural regrowth guard (F-073, PROP-56 — replaces the PROP-38 byte cap)", () => {
  it("this merge grows AGENTS.md only within the bounded per-merge deltas and per-entry cap", () => {
    const base = mergeBaseAgents();
    const now = readFileSync("AGENTS.md", "utf8");
    expect(regrowthViolations(base, now)).toEqual([]);
  });

  it("AC 2 benign case: a well-formed amendment-record append passes without touching any pin", () => {
    const base = readFileSync("AGENTS.md", "utf8");
    const entry =
      "- **2026-12-08 — F-999 (fixture): a benign, well-formed dated entry " +
      "appended by the F-073 regrowth-guard fixture (≤2 lines, pointer " +
      "present).** → features/F-999/\n";
    const appended =
      base.replace(/\n*$/, "\n") + entry;
    expect(regrowthViolations(base, appended)).toEqual([]);
  });

  it("mutation: a junk dump entry breaches the per-entry cap", () => {
    const base = readFileSync("AGENTS.md", "utf8");
    const junk = `- **2026-12-08 — F-998 (fixture): ${"x".repeat(900)}** → features/F-998/\n`;
    const appended = base.replace(/\n*$/, "\n") + junk;
    const violations = regrowthViolations(base, appended);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/per-entry cap|entry is \d+ B/);
  });

  it("mutation: silent record doubling breaches the per-merge record delta", () => {
    const base = readFileSync("AGENTS.md", "utf8");
    // Many small, individually-legal entries that together double the
    // record — the per-entry cap cannot catch this; the delta does.
    const dump = Array.from(
      { length: 40 },
      (_, i) =>
        `- **2026-12-08 — F-997-${i} (fixture): one-line compact entry.** → features/F-997/\n`,
    ).join("");
    const doubled = base + dump;
    const violations = regrowthViolations(base, doubled);
    expect(violations.some((v) => v.includes("amendment record grew"))).toBe(
      true,
    );
  });

  it("mutation: a body rewrite that balloons Current state breaches the per-merge body delta", () => {
    const base = readFileSync("AGENTS.md", "utf8");
    const { body, record } = splitAgents(base);
    const ballooned =
      body + `<!-- fixture padding -->\n${"b".repeat(MAX_BODY_GROWTH_BYTES + 1)}\n\n` + record;
    const violations = regrowthViolations(base, ballooned);
    expect(violations.some((v) => v.includes("body grew"))).toBe(true);
  });

  it("a prune (record shrink, PROP-52) passes — growth is capped, compaction is welcome", () => {
    const base = readFileSync("AGENTS.md", "utf8");
    const { body } = splitAgents(base);
    const pruned = `${body}${AMENDMENT_HEADER}\n\n- **2026-12-08 — F-996 (fixture): the record compacted to one pointer.** → features/F-996/\n`;
    expect(regrowthViolations(base, pruned)).toEqual([]);
  });

  // F-073 tester boundaries: at-cap passes, +1 fails, for each of the three
  // caps. The fixtures are built FROM the constants (never literals), so a
  // gv-pm-ratified cap change re-derives these boundaries automatically —
  // the same anti-churn discipline the guard itself installs. Entries are
  // ASCII-only, so char count == contentBytes.
  /** An ASCII-only fixture entry whose appended footprint (entry text +
   * terminating newline) is exactly `appendedBytes` bytes. */
  function fixtureEntry(tag: string, appendedBytes: number): string {
    const head = `- **2026-12-08 - ${tag} (fixture): `;
    const tail = `** -> features/${tag}/`;
    const padLen = appendedBytes - 1 - head.length - tail.length;
    if (padLen < 0) {
      throw new Error(`fixture entry ${tag} cannot fit ${appendedBytes} B`);
    }
    return head + "x".repeat(padLen) + tail + "\n";
  }

  it("boundary: a per-entry size exactly at MAX_ENTRY_BYTES passes; one byte over fails", () => {
    const base = readFileSync("AGENTS.md", "utf8").replace(/\n*$/, "\n");
    // Entry text = MAX_ENTRY_BYTES bytes (the +1 is the terminating newline).
    const atCap = base + fixtureEntry("F-995", MAX_ENTRY_BYTES + 1);
    expect(regrowthViolations(base, atCap)).toEqual([]);
    const over = base + fixtureEntry("F-995b", MAX_ENTRY_BYTES + 2);
    const violations = regrowthViolations(base, over);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/per-entry cap|entry is \d+ B/);
  });

  it("boundary: a record delta exactly at MAX_RECORD_GROWTH_BYTES (four individually-legal entries) passes; one byte over fails on the delta alone", () => {
    const base = readFileSync("AGENTS.md", "utf8").replace(/\n*$/, "\n");
    // 4 entries of (MAX_ENTRY_BYTES - 1) text + newline each: 4 × 768 = 3072.
    const four = [
      fixtureEntry("F-994-a", MAX_ENTRY_BYTES),
      fixtureEntry("F-994-b", MAX_ENTRY_BYTES),
      fixtureEntry("F-994-c", MAX_ENTRY_BYTES),
      fixtureEntry("F-994-d", MAX_ENTRY_BYTES),
    ].join("");
    expect(regrowthViolations(base, base + four)).toEqual([]);
    // 3 × 768 + 1 × 769 = 3073 — over the record delta while every entry
    // stays ≤ MAX_ENTRY_BYTES: only the per-merge delta catches it.
    const over =
      fixtureEntry("F-994-a", MAX_ENTRY_BYTES) +
      fixtureEntry("F-994-b", MAX_ENTRY_BYTES) +
      fixtureEntry("F-994-c", MAX_ENTRY_BYTES) +
      fixtureEntry("F-994-d", MAX_ENTRY_BYTES + 1);
    const violations = regrowthViolations(base, base + over);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/amendment record grew/);
  });

  it("boundary: a body append exactly at MAX_BODY_GROWTH_BYTES passes; one byte over fails", () => {
    const base = readFileSync("AGENTS.md", "utf8");
    const { body, record } = splitAgents(base);
    const atCap = body + "b".repeat(MAX_BODY_GROWTH_BYTES) + record;
    expect(regrowthViolations(base, atCap)).toEqual([]);
    const over = body + "b".repeat(MAX_BODY_GROWTH_BYTES + 1) + record;
    const violations = regrowthViolations(base, over);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatch(/body grew/);
  });
});
