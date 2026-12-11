import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * PROP-32 (F-058): the one-line AGENTS.md state stamp that rides every merge
 * commit. The worktree AGENTS.md "Current state" was a full feature cycle
 * stale (PROP-32: prose refresh happens only at PM stage reviews, while
 * merges happen several times per day), and every fresh agent turn reads
 * AGENTS.md first — so the merge itself now upserts one mechanical stamp
 * line under "## Current state". Stage-review prose stays with the PM at
 * stage checkpoints (F-053-style); the stamp is state, not a design
 * decision, so its updates need no dated amendment.
 *
 * Placement: at the END of the "## Current state" section. The F-016/F-053
 * guard (src/docs.test.ts) pins the section's first non-blank line as the
 * PM-maintained "State as of …" prose — the mechanical stamp must never
 * displace it, so it is appended after the section's prose.
 */

export const STAMP_PREFIX = "> Last merge:";

/** The one stamp line: feature id, short hash, date, optional stage-review status. */
export function agentsStampLine({ featureId, shortHash, date, stageReview }) {
  const base = `${STAMP_PREFIX} ${featureId} @${shortHash} ${date}`;
  return stageReview ? `${base} | Stage review: ${stageReview}` : base;
}

/**
 * Upsert the stamp line in AGENTS.md text. Everything outside the stamp line
 * is byte-identical: original line endings, prose, and every other section
 * are preserved; only the one stamp line is inserted or replaced in place.
 * Returns { ok: true, text } or { ok: false, error } (text untouched) when
 * the Current-state section is missing.
 */
export function upsertAgentsStamp(text, stampLine) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  const heading = lines.findIndex((line) => /^## Current state\s*$/.test(line));
  if (heading === -1) {
    return { ok: false, error: 'AGENTS.md has no "## Current state" heading — stamp not written.' };
  }
  // Section bounds: from the heading to the line before the next "## " heading.
  let end = lines.length;
  for (let i = heading + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  const existing = lines.findIndex((line, i) => i > heading && i < end && line.startsWith(STAMP_PREFIX));
  if (existing !== -1) {
    lines[existing] = stampLine;
  } else {
    lines.splice(end, 0, stampLine);
  }
  return { ok: true, text: lines.join(eol) };
}

/**
 * Apply the stamp to the worktree AGENTS.md (read → upsert → write).
 * Returns { ok: true, changed } with `changed: false` when the stamp line
 * was already current, or { ok: false, error } (file untouched) when
 * AGENTS.md is missing or has no Current-state heading — the merge path
 * logs a warning then; the stamp is auxiliary and must never fail a merge.
 */
export function stampWorktreeAgentsMd(tree, stampLine) {
  const path = join(tree, "AGENTS.md");
  if (!existsSync(path)) {
    return { ok: false, error: `AGENTS.md not found at ${path} — stamp not written.` };
  }
  const before = readFileSync(path, "utf8");
  const res = upsertAgentsStamp(before, stampLine);
  if (!res.ok) return res;
  if (res.text === before) return { ok: true, changed: false };
  writeFileSync(path, res.text, "utf8");
  return { ok: true, changed: true };
}
