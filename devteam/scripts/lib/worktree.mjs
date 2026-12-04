import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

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

export function gitCmd(treePath, args, timeoutMs) {
  return git(treePath, args, timeoutMs);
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

/** Mechanical merge of an approved feature branch into devteam/main. */
export function mergeApprovedFeature(config, feature, log) {
  const { tree } = config;
  const branch = `devteam/${feature.id}`;

  // Worktree must be on devteam/main and clean.
  const st = git(tree, ["status", "--porcelain"]);
  if (st.out.trim().length > 0) {
    return { ok: false, error: `Worktree is dirty at merge time — refusing to merge:\n${st.out}` };
  }
  const head = git(tree, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (head.out !== "devteam/main") {
    const co = git(tree, ["checkout", "devteam/main"]);
    if (!co.ok) return { ok: false, error: `Cannot checkout devteam/main: ${co.out}` };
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
    return { ok: false, error: `Merge conflict (aborted): ${merged.out}` };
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
 * Push devteam/main to origin/main (backup after every merge, as in the
 * Learning Tool). The worktree carries origin = this repo's remote;
 * devteam/main is a fast-forward of main by construction (it branches from
 * main and only gains --no-ff merges), so the push needs no force.
 * Best-effort: a failed push (offline, credential hiccup) must never block
 * the pipeline — the next successful merge retries and origin catches up
 * then. Groundwork config sets pushRemote: false until Joseph turns it on.
 */
export function pushOriginMain(config, log) {
  const { tree } = config;
  const pushed = git(tree, ["push", "origin", "devteam/main:main"], 120_000);
  if (pushed.ok) {
    log("Pushed devteam/main to origin/main.");
    return true;
  }
  log(`Push to origin/main FAILED (best-effort; retried at the next merge): ${pushed.out.slice(-300)}`);
  return false;
}
