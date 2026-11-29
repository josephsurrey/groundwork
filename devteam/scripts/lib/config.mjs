import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  appendFileSync,
  openSync,
  closeSync,
  writeSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const DEVTEAM = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

export function loadConfig(overrides = {}) {
  const configPath = process.env.GV_DEVTEAM_CONFIG ?? join(DEVTEAM, "config.json");
  const base = JSON.parse(readFileSync(configPath, "utf8"));
  const merged = { ...base, ...overrides };
  merged.devteam = overrides.devteam ?? base.devteam ?? DEVTEAM;
  merged.state = overrides.state ?? base.state ?? join(DEVTEAM, "state");
  merged.workspace = overrides.workspace ?? base.workspace ?? join(DEVTEAM, "workspace");
  merged.tree = overrides.tree ?? base.tree ?? join(DEVTEAM, "worktree");
  return merged;
}

/** Atomic JSON write: temp file + rename, so a power cut never leaves a half-file. */
export function writeJsonAtomic(filePath, value) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  rmSync(filePath, { force: true });
  renameSync(tmp, filePath);
}

export function readJsonIfExists(filePath, fallback = null) {
  try {
    // Strip a UTF-8 BOM if present (Windows editors/tools add one); JSON.parse
    // throws on it, which would silently fall back to `fallback` and lose state.
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function ensureDirs(config) {
  for (const dir of [
    config.state,
    config.workspace,
    join(config.state, "logs"),
    join(config.state, "screenshots"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function logLine(config, line) {
  const stamp = new Date().toISOString();
  const text = `[${stamp}] ${line}\n`;
  try {
    appendFileSync(join(config.state, "logs", "orchestrator.log"), text, "utf8");
  } catch {
    /* ignore */
  }
  process.stdout.write(text);
}

/** Touch an empty heartbeat file (mtime is the signal). */
export function touchHeartbeat(config) {
  const path = join(config.state, "heartbeat");
  try {
    closeSync(openSync(path, "a"));
  } catch {
    /* ignore */
  }
}

/** Single-instance lock. Stale locks (dead pid) are broken automatically. */
export function acquireLock(config) {
  const lockPath = join(config.state, "lock.json");
  // Exclusive-create claim: openSync "wx" fails atomically if the file
  // exists, so two starting orchestrators can never both claim (the old
  // read-then-write flow had a break window where both thought they won).
  const claim = () => {
    try {
      const fd = openSync(lockPath, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      closeSync(fd);
      return true;
    } catch (err) {
      if (err?.code === "EEXIST") return false;
      throw err;
    }
  };
  if (claim()) return { ok: true };
  const existing = readJsonIfExists(lockPath);
  if (existing?.pid) {
    try {
      process.kill(existing.pid, 0);
      return { ok: false, holder: existing };
    } catch {
      logLine(config, `Breaking stale lock held by dead pid ${existing.pid}`);
    }
  } else {
    logLine(config, `Breaking unreadable lock file at ${lockPath}`);
  }
  rmSync(lockPath, { force: true });
  if (claim()) return { ok: true };
  // Someone claimed in the break window — we lost the race.
  const winner = readJsonIfExists(lockPath);
  return { ok: false, holder: winner ?? existing };
}

export function releaseLock(config) {
  rmSync(join(config.state, "lock.json"), { force: true });
}

export function heartbeat(config, patch) {
  const path = join(config.state, "heartbeat.json");
  const current = readJsonIfExists(path, {});
  // Spread order matters: current first, so the fresh pid/at can never be
  // clobbered by stale values from the previous heartbeat (seen live: the
  // pid stayed at a process dead for two restarts, so a stale `at` made the
  // dashboard cry "no heartbeat" while a turn was running).
  writeJsonAtomic(path, { ...current, pid: process.pid, at: new Date().toISOString(), ...patch });
}
