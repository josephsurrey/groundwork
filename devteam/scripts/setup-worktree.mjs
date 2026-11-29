/**
 * One-time setup: create the isolated dev-team worktree and verify the
 * environment. Idempotent — safe to run repeatedly.
 */
import { loadConfig, ensureDirs, logLine } from "./lib/config.mjs";
import { ensureWorktree } from "./lib/worktree.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";

const config = loadConfig();
ensureDirs(config);

const log = (m) => logLine(config, `[setup] ${m}`);

log("Ensuring dev-team worktree…");
const wt = ensureWorktree(config, log);
if (!wt.ok) {
  log(`SETUP FAILED: ${wt.error}`);
  process.exit(1);
}

// Verify the app build exists; report (not build — orchestrator handles it).
const appEntry = join(config.tree, "apps", "desktop", "out", "main", "index.js");
log(existsSync(appEntry) ? "App build present." : "App build missing (will be built before E2E).");

// Verify opencode CLI is reachable.
const { spawnSync } = await import("node:child_process");
const oc = spawnSync("cmd", ["/c", "opencode", "--version"], { encoding: "utf8", windowsHide: true });
log(oc.status === 0 ? `OpenCode CLI: ${String(oc.stdout).trim()}` : "WARNING: opencode CLI not reachable via cmd /c.");

log("Setup complete.");
