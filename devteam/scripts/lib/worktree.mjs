import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join, dirname, isAbsolute } from "node:path";

import { agentsStampLine, stampWorktreeAgentsMd } from "./agents-stamp.mjs";

function git(repoPath, args, timeoutMs = 120_000) {
  const r = spawnSync("git", args, {
    cwd: repoPath,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), status: r.status };
}

/** Like git(), but returns stdout/stderr verbatim (needed for -z porcelain). */
function gitRaw(repoPath, args, timeoutMs = 120_000) {
  const r = spawnSync("git", args, {
    cwd: repoPath,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  return {
    ok: r.status === 0,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    status: r.status,
  };
}

export function gitCmd(treePath, args, timeoutMs) {
  return git(treePath, args, timeoutMs);
}

const LOCAL_IGNORE_MARKER = "# devteam orchestrator: generated artifacts (never committed)";

/**
 * Add local-only ignore rules (config.localIgnore) to the product repo's
 * .git/info/exclude. Generated test telemetry must never block a merge, but it
 * must also never be committed to the product: .git/info/exclude is local to
 * this clone and invisible to git history. Idempotent; called every cycle.
 */
export function ensureLocalIgnores(config, log = () => {}) {
  const patterns = (config.localIgnore ?? [])
    .map((p) => String(p).trim().replace(/\\/g, "/"))
    .filter(Boolean);
  if (patterns.length === 0) return { ok: true };
  if (!config.repo || !existsSync(config.repo)) {
    return { ok: false, error: `Cannot add local ignores: repo path does not exist (${config.repo ?? "?"})` };
  }
  const resolved = git(config.repo, ["rev-parse", "--git-path", "info/exclude"]);
  if (!resolved.ok) {
    return { ok: false, error: `Cannot resolve .git/info/exclude: ${resolved.out}` };
  }
  const rel = resolved.out.trim();
  const excludePath = isAbsolute(rel) ? rel : join(config.repo, rel);
  let text = "";
  try {
    text = readFileSync(excludePath, "utf8");
  } catch {
    /* file may not exist yet */
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const missing = patterns.filter((p) => !lines.includes(p));
  if (missing.length === 0) return { ok: true };
  const prefix = text.length > 0 && !text.endsWith("\n") ? "\n" : "";
  const block = `${prefix}\n${LOCAL_IGNORE_MARKER}\n${missing.join("\n")}\n`;
  try {
    mkdirSync(dirname(excludePath), { recursive: true });
    writeFileSync(excludePath, text + block, "utf8");
  } catch (err) {
    return { ok: false, error: `Cannot write ${excludePath}: ${err.message}` };
  }
  log(`git local exclude: ignoring generated path(s): ${missing.join(", ")}`);
  return { ok: true };
}

/**
 * Parse `git status --porcelain=v1 -z --untracked-files=all` output. NUL
 * separation preserves paths with spaces; rename/copy entries carry the
 * original path as the following record, which is skipped.
 */
function parseStatusEntries(zOut) {
  const entries = [];
  const parts = zOut.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    const code = rec.slice(0, 2);
    const path = rec.slice(3).replace(/\\/g, "/");
    if (code[0] === "R" || code[0] === "C") i += 1;
    entries.push({ code, path });
  }
  return entries;
}

/** PM-authored docs of record: AGENTS.md/README.md and text docs under docs/. */
function isDocsAmendmentPath(path) {
  const p = path.replace(/\\/g, "/");
  if (p === "AGENTS.md" || p === "README.md") return true;
  return p.startsWith("docs/") && /\.(md|mdx|txt)$/i.test(p);
}

/** Known generated artifacts that are never product source. */
function isGeneratedPath(config, path) {
  const p = path.replace(/\\/g, "/");
  const patterns = config.generatedDirtyPaths ?? ["workspace/metrics.jsonl"];
  return patterns.some((pat) => {
    const norm = String(pat).trim().replace(/\\/g, "/").replace(/\/+$/, "");
    return norm.length > 0 && (p === norm || p.startsWith(`${norm}/`));
  });
}

/**
 * Move an untracked generated artifact out of the worktree instead of deleting
 * it: test telemetry can be useful evidence, and a merge must not destroy it.
 */
function quarantineUntracked(config, tree, path, log) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const src = join(tree, path);
  const dest = join(config.workspace, "quarantine", stamp, path);
  try {
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(src, dest);
    log(`Quarantined generated artifact before merge: ${path} -> ${dest}`);
    return { ok: true };
  } catch (err) {
    try {
      rmSync(src, { recursive: true, force: true });
      log(`Removed generated artifact before merge (quarantine rename failed): ${path}`);
      return { ok: true };
    } catch (err2) {
      return { ok: false, error: `Cannot clear generated artifact ${path}: ${err2.message}` };
    }
  }
}

/**
 * Ensure the isolated dev-team worktree exists, pinned to branch devteam/main.
 * The user's own checkout (and any uncommitted WIP in it) is never touched:
 * all agent work happens inside the worktree on feature branches.
 *
 * opts.allowBranch: a devteam/<id> branch that may be left DIRTY in the
 * worktree — the in-flight feature's branch. A turn killed mid-build (quota,
 * timeout) leaves uncommitted work behind; the builder's preserved session
 * resumes exactly there, so refusing would turn a recoverable event into a
 * hard stop (seen live 2026-11-06 after a 402 killed F-004's build turn).
 */
export function ensureWorktree(config, log, opts = {}) {
  const { repo, tree } = config;

  // 0. Local-only ignores for generated artifacts, so they never appear as
  // untracked dirt and never block a merge. Best effort: mergeApprovedFeature
  // quarantines them if this fails.
  const ignore = ensureLocalIgnores(config, log);
  if (!ignore.ok) log(`Warning: local git excludes unavailable (${ignore.error}); merge will clean generated artifacts per attempt.`);

  // 1. devteam/main branch exists locally (from main's HEAD if new).
  const hasBranch = git(repo, ["rev-parse", "--verify", "devteam/main"]);
  if (!hasBranch.ok) {
    const head = git(repo, ["rev-parse", "HEAD"]);
    if (!head.ok) return { ok: false, error: `Cannot resolve HEAD in repo: ${head.out}` };
    log(`Creating branch devteam/main at ${head.out.slice(0, 12)}`);
    const created = git(repo, ["branch", "devteam/main", "HEAD"]);
    if (!created.ok) return { ok: false, error: `Cannot create devteam/main: ${created.out}` };
  }

  // 2. Worktree checked out at devteam/main.
  const wt = git(repo, ["worktree", "list", "--porcelain"]);
  const norm = (p) => String(p).replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const lines = wt.out.split(/\r?\n/);
  let already = false;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("worktree ")) continue;
    const path = norm(lines[i].slice("worktree ".length));
    if (path !== norm(tree)) continue;
    // Scan the rest of this block for the branch line.
    for (let j = i + 1; j < lines.length && lines[j].trim() !== ""; j++) {
      if (lines[j] === "branch refs/heads/devteam/main") already = true;
    }
    break;
  }
  if (!already) {
    if (existsSync(tree)) {
      // Agents may leave the worktree on a feature branch (e.g. the PM
      // re-verifies gates on devteam/<id>). If it is clean and on a devteam/*
      // branch, return it to devteam/main — this is recoverable state, not an
      // error. A dirty tree or a foreign branch still halts for a human.
      const branch = git(tree, ["rev-parse", "--abbrev-ref", "HEAD"]);
      const dirty = git(tree, ["status", "--porcelain"]);
      const cur = branch.ok ? branch.out.trim() : "";
      const inFlightBranch = opts.allowBranch && cur === opts.allowBranch;
      if (/^devteam\//.test(cur) && cur !== "devteam/main" && !dirty.out) {
        log(`Worktree was left on ${cur} — returning it to devteam/main`);
        const co = git(tree, ["checkout", "devteam/main"]);
        if (!co.ok) return { ok: false, error: `Cannot return worktree to devteam/main: ${co.out}` };
      } else if (inFlightBranch && dirty.out) {
        // In-flight feature's branch with WIP — resume in place; the agent's
        // preserved session continues exactly here.
        log(`Worktree left dirty on ${cur} (feature in flight) — resuming in place`);
      } else {
        return {
          ok: false,
          error: `Worktree path exists but is not a clean devteam/main worktree: ${tree} (branch: ${cur || "?"}${dirty.out ? ", uncommitted changes" : ""}). Remove it manually or fix config.`,
        };
      }
    } else {
      log(`Adding worktree at ${tree}`);
      const added = git(repo, ["worktree", "add", tree, "devteam/main"]);
      if (!added.ok) return { ok: false, error: `Cannot add worktree: ${added.out}` };
    }
  }

  // 3. Dependencies installed.
  if (!existsSync(join(tree, "node_modules"))) {
    log("Installing dependencies in worktree (pnpm install)…");
    const inst = spawnSync("cmd", ["/c", "pnpm", "install"], {
      cwd: tree,
      encoding: "utf8",
      timeout: 3_600_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (inst.status !== 0) {
      return { ok: false, error: `pnpm install failed in worktree: ${String(inst.stderr ?? inst.stdout ?? "").slice(-2000)}` };
    }
  }

  // 4. (Groundwork is a PWA — the Learning Tool's Electron-binary pre-flight
  //     check has no equivalent here; nothing to verify at this step.)

  return { ok: true };
}

/**
 * Mechanical merge of an approved feature branch into devteam/main.
 *
 * Dirt at merge time is classified mechanically instead of being a blanket
 * refusal. Two classes are recoverable and MUST NOT loop the pipeline:
 *
 *  1. PM-authored docs amendments (AGENTS.md, README.md, docs/**.md). The PM
 *     records delegated-review decisions as dated amendments and legitimately
 *     leaves them uncommitted. Seen live 2026-12-03: F-045's dated AGENTS.md
 *     amendment (24 insertions, 1 deletion) blocked 8 PM/gate/E2E cycles; the
 *     F-041 precedent (33af71a) says such an amendment is committed docs-only.
 *     Commit them here, mechanically, on whatever branch the worktree is on;
 *     the merge then carries them into devteam/main.
 *
 *  2. Known generated artifacts (workspace/metrics.jsonl and anything listed
 *     in config.generatedDirtyPaths). Test telemetry is not product source.
 *     Local .git/info/exclude rules normally hide them before this point; if
 *     they still appear (e.g. the exclude file is unwritable) they are moved
 *     to workspace/quarantine/ rather than deleted.
 *
 * Anything else — source edits, unknown untracked files, tracked generated
 * files — still refuses. That is the safety line: the orchestrator never
 * silently commits or discards agent code.
 *
 * Failure returns carry a machine-readable `code` so run.mjs can tell a retry
 * (dirty path / conflict) apart from an infrastructure failure.
 */
export function mergeApprovedFeature(config, feature, log) {
  const { tree } = config;
  const branch = `devteam/${feature.id}`;

  const ignore = ensureLocalIgnores(config, log);
  if (!ignore.ok) log(`Warning: local git excludes unavailable (${ignore.error}); cleaning known generated artifacts per merge.`);

  const readStatus = () => {
    const r = gitRaw(tree, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    return { ok: r.ok, entries: r.ok ? parseStatusEntries(r.stdout) : [], raw: `${r.stdout}${r.stderr}` };
  };

  let st = readStatus();
  if (!st.ok) return { ok: false, code: "status-failed", error: `Cannot read worktree status: ${st.raw}` };
  let entries = st.entries;

  // Generated artifacts: tracked ones are real modifications and refuse;
  // untracked ones are quarantined so the merge can proceed without data loss.
  const generated = entries.filter((e) => isGeneratedPath(config, e.path));
  const trackedGenerated = generated.filter((e) => e.code.trim() !== "??");
  if (trackedGenerated.length > 0) {
    return {
      ok: false,
      code: "dirty-worktree",
      dirty: trackedGenerated.map((e) => e.path),
      error: `Worktree is dirty at merge time - refusing to merge; known generated paths are TRACKED and modified (never silently discard tracked content):\n${trackedGenerated
        .map((e) => `${e.code} ${e.path}`)
        .join("\n")}`,
    };
  }
  for (const e of generated) {
    const q = quarantineUntracked(config, tree, e.path, log);
    if (!q.ok) {
      return {
        ok: false,
        code: "dirty-worktree",
        dirty: [e.path],
        error: `Worktree is dirty at merge time - refusing to merge; cannot clear generated artifact:\n${e.code} ${e.path}\n${q.error}`,
      };
    }
  }
  if (generated.length > 0) {
    st = readStatus();
    if (!st.ok) return { ok: false, code: "status-failed", error: `Cannot re-read worktree status: ${st.raw}` };
    entries = st.entries;
  }

  // PM docs amendments: commit mechanically; anything else refuses.
  const docs = entries.filter((e) => isDocsAmendmentPath(e.path));
  const others = entries.filter((e) => !isDocsAmendmentPath(e.path));
  if (others.length > 0) {
    return {
      ok: false,
      code: "dirty-worktree",
      dirty: others.map((e) => e.path),
      error: `Worktree is dirty at merge time - refusing to merge; these paths are neither PM docs amendments nor known generated artifacts:\n${others
        .map((e) => `${e.code} ${e.path}`)
        .join("\n")}\n\nCommit, stash, or remove them, then resume.`,
    };
  }
  if (docs.length > 0) {
    const paths = [...new Set(docs.map((e) => e.path))];
    const add = git(tree, ["add", "--", ...paths]);
    if (!add.ok) {
      return { ok: false, code: "docs-commit-failed", error: `Cannot stage PM docs amendment(s) ${paths.join(", ")}: ${add.out}` };
    }
    const commit = git(tree, [
      "commit",
      "-m",
      `docs: ${feature.id} amendment of record - PM docs amendment left uncommitted at merge time, folded in mechanically`,
      "--",
      ...paths,
    ]);
    if (!commit.ok) {
      return { ok: false, code: "docs-commit-failed", error: `Cannot commit PM docs amendment(s) ${paths.join(", ")}: ${commit.out}` };
    }
    log(`Committed PM docs amendment(s) before merging ${branch}: ${paths.join(", ")}`);
    st = readStatus();
    if (!st.ok) return { ok: false, code: "status-failed", error: `Cannot re-read worktree status: ${st.raw}` };
    if (st.entries.length > 0) {
      return {
        ok: false,
        code: "dirty-worktree",
        dirty: st.entries.map((e) => e.path),
        error: `Worktree is still dirty after committing PM docs amendment(s) - refusing to merge:\n${st.entries
          .map((e) => `${e.code} ${e.path}`)
          .join("\n")}`,
      };
    }
  }

  const head = git(tree, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (head.out !== "devteam/main") {
    const co = git(tree, ["checkout", "devteam/main"]);
    if (!co.ok) return { ok: false, code: "checkout-failed", error: `Cannot checkout devteam/main: ${co.out}` };
  }
  const ancestor = git(tree, ["merge-base", "--is-ancestor", branch, "devteam/main"]);
  if (ancestor.ok) {
    log(`Branch ${branch} already merged.`);
    return { ok: true, alreadyMerged: true };
  }
  // PROP-32 (F-058): the one-line AGENTS.md state stamp rides the merge
  // commit itself — the merge is created with --no-commit, the stamp is
  // upserted in the worktree copy, then the merge commit completes with both.
  // The stamp hash is the merged feature-branch tip (a merge commit cannot
  // contain its own hash); stage-review status is not tracked at merge time,
  // so it is omitted rather than invented (F-058 deliverable 1). A stamp
  // failure is logged and never fails the merge — the merge is the
  // pipeline-critical operation; the stamp is auxiliary state.
  const tip = git(tree, ["rev-parse", "--short", branch]);
  const stampLine = agentsStampLine({
    featureId: feature.id,
    shortHash: tip.ok ? tip.out.trim() : "unknown",
    date: new Date().toISOString().slice(0, 10),
  });
  const merged = git(tree, ["merge", "--no-ff", "--no-commit", branch]);
  if (!merged.ok) {
    git(tree, ["merge", "--abort"]);
    return { ok: false, code: "merge-conflict", error: `Merge conflict (aborted): ${merged.out}` };
  }
  const stamped = stampWorktreeAgentsMd(tree, stampLine);
  if (stamped.ok) {
    if (stamped.changed) git(tree, ["add", "AGENTS.md"]);
  } else {
    log(`  AGENTS.md state stamp not written: ${stamped.error}`);
  }
  const commit = git(tree, ["commit", "-m", `Merge ${feature.id}: ${feature.title}`]);
  if (!commit.ok) {
    git(tree, ["merge", "--abort"]);
    return { ok: false, error: `Merge commit failed: ${commit.out}` };
  }
  log(`Merged ${branch} into devteam/main.`);
  return { ok: true, stamped: stamped.ok };
}

/**
 * Push devteam/main to origin/devteam/main (backup after every merge, as in
 * the Learning Tool). The worktree carries origin = this repo's remote.
 * Groundwork deviation (amendment 2026-11-30): origin/main is Joseph's
 * promotion branch and carries main-only commits, so devteam/main is NOT a
 * fast-forward of main in this repo — the push targets the devteam/main
 * branch on origin instead (always fast-forwardable: only these pushes and
 * merge commits advance it). Joseph merges devteam/main into his local main
 * after review, as before.
 * Best-effort: a failed push (offline, credential hiccup) must never block
 * the pipeline — the next successful merge retries and origin catches up
 * then.
 */
export function pushOriginMain(config, log) {
  const { tree } = config;
  const pushed = git(tree, ["push", "origin", "devteam/main:devteam/main"], 120_000);
  if (pushed.ok) {
    log("Pushed devteam/main to origin/devteam/main.");
    return true;
  }
  log(`Push to origin/main FAILED (best-effort; retried at the next merge): ${pushed.out.slice(-300)}`);
  return false;
}
