/**
 * Keep-awake lifecycle for the orchestrator (zero dependencies).
 *
 * Windows put the PC into standby mid-pipeline (seen live 2026-11-07:
 * 5h25m frozen, recovered only when the human returned). This module keeps
 * one small PowerShell helper alive (scripts/keep-awake.ps1) that holds a
 * SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) request — the
 * OS guarantees the request dies with that process, so the machine cannot be
 * stuck awake by a crash.
 *
 * Lifecycle:
 * - ensureKeepAwake(): called at orchestrator startup. Kills any stale
 *   helper from a hard-killed previous run (pid file), then starts a fresh
 *   one and records its pid.
 * - stopKeepAwake(): called on graceful exit, so a deliberately stopped
 *   pipeline does not hold the machine awake. The helper's own 15-min
 *   heartbeat check backstops a hard kill.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJsonIfExists, writeJsonAtomic } from "./config.mjs";

const pidFile = (config) => join(config.state, "keep-awake.json");

function killHelper(config, pid) {
  if (!pid) return;
  try {
    // Only kill it if it really is one of our hidden keep-awake helpers.
    const probe = spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `(Get-Process -Id ${pid} -ErrorAction Stop).Path`],
      { encoding: "utf8", timeout: 15_000, windowsHide: true },
    );
    const path = String(probe.stdout ?? "").trim();
    if (/powershell/i.test(path) || probe.status !== 0) {
      // status!==0 means already gone — nothing to do either way.
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 15_000,
        windowsHide: true,
      });
    }
  } catch {
    /* best effort */
  }
}

/** Ensure a keep-awake helper is running (fresh, never stale). */
export function ensureKeepAwake(config, log) {
  try {
    const prior = readJsonIfExists(pidFile(config));
    if (prior?.pid) killHelper(config, prior.pid);

    const script = join(config.devteam, "scripts", "keep-awake.ps1");
    if (!existsSync(script)) {
      log("keep-awake: helper script missing — system sleep is NOT prevented");
      return null;
    }
    const child = spawn(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
      { windowsHide: true, stdio: "ignore", detached: false },
    );
    child.on("error", () => {
      /* helper died; the OS sleep timer returns — logged once below */
    });
    writeJsonAtomic(pidFile(config), { pid: child.pid, startedAt: new Date().toISOString() });
    log(
      `keep-awake: system sleep prevented while the pipeline runs (helper pid ${child.pid}; display may still sleep; request dies with the process)`,
    );
    return child.pid;
  } catch (e) {
    log(`keep-awake: could not start helper (${e?.message ?? e}) — system sleep is NOT prevented`);
    return null;
  }
}

/** Stop the helper (graceful orchestrator exit). */
export function stopKeepAwake(config) {
  try {
    const cur = readJsonIfExists(pidFile(config));
    if (cur?.pid) {
      killHelper(config, cur.pid);
      writeJsonAtomic(pidFile(config), { pid: null, stoppedAt: new Date().toISOString() });
    }
  } catch {
    /* best effort */
  }
}
