/**
 * Live dashboard server for the Groundwork dev team.
 *
 * Zero dependencies. Read-only: it never writes to the pipeline state, it only
 * reads the same on-disk artifacts the orchestrator maintains (state.json,
 * queue.json, per-feature handoff files, orchestrator.log), plus git refs and
 * the OpenCode service API for live agent activity.
 *
 * Endpoints:
 *   GET /            -> index.html (single page, polls /api/summary)
 *   GET /api/summary -> one JSON blob with everything the UI needs
 *
 * Binds to 127.0.0.1 only (not exposed to the network). Default port 7790.
 * (7788 is the Learning Tool Dev Team's dashboard; 7789 was amended away —
 * it collided with the Business Team dashboard. Both may run at the same
 * time as this one.)
 */

import http from "node:http";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync, spawnSync } from "node:child_process";

const rootDir = dirname(dirname(fileURLToPath(import.meta.url)));
const cfg = JSON.parse(
  readFileSync(join(rootDir, "config.json"), "utf8").replace(/^\uFEFF/, ""),
);

const PORT = Number(process.env.DASHBOARD_PORT ?? 7790);
// Bind: 127.0.0.1 only. The dashboard exposes pipeline internals, not secrets,
// but it is still an internal surface — keep it off the network.
const HOST = process.env.DASHBOARD_HOST ?? "127.0.0.1";

// ---------------------------------------------------------------- helpers

const readJson = (p, fallback = null) => {
  try {
    return JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fallback;
  }
};

const clip = (s, n = 220) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const mtimeOf = (p) => {
  try {
    return statSync(p).mtime.toISOString();
  } catch {
    return null;
  }
};

function git(tree, args, timeoutMs = 8000) {
  try {
    return execSync(`git -C "${tree}" ${args}`, {
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
    }).trim();
  } catch {
    return "";
  }
}

// OpenCode service discovery + direct HTTP API (no CLI spawn — the CLI's
// spawnSync has a 1 MB stdout default that silently breaks on long sessions).
let svcCache = { at: 0, svc: null };
function opencodeService() {
  if (Date.now() - svcCache.at < 10_000) return svcCache.svc;
  try {
    const svc = JSON.parse(
      readFileSync(join(homedir(), ".local", "state", "opencode", "service.json"), "utf8"),
    );
    svcCache = { at: Date.now(), svc };
    return svc;
  } catch {
    return svcCache.svc;
  }
}

async function ocApi(path) {
  const svc = opencodeService();
  if (!svc?.url || !svc?.password) return null;
  try {
    const r = await fetch(svc.url + path, {
      headers: {
        authorization: "Basic " + Buffer.from(`opencode:${svc.password}`).toString("base64"),
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    return (await r.json())?.data ?? null;
  } catch {
    return null;
  }
}

// Session message poll (cached — keeps the 3 s UI poll cheap).
let sessionCache = { id: null, at: 0, data: null };
async function sessionMessages(sessionId, maxAgeMs = 2500) {
  if (!sessionId) return null;
  if (sessionCache.id === sessionId && Date.now() - sessionCache.at < maxAgeMs) {
    return sessionCache.data;
  }
  const data = await ocApi(`/api/session/${sessionId}/message`);
  if (data !== null) sessionCache = { id: sessionId, at: Date.now(), data };
  return sessionCache.id === sessionId ? sessionCache.data : data;
}

// ---------------------------------------------------------------- assemblers

const STAGES = ["spec", "build", "test", "pm", "merged"];
function stageOf(status) {
  switch (status) {
    case "planned":
      return { idx: 1, label: "planned" };
    case "building":
      return { idx: 1, label: "building" };
    case "testing":
      return { idx: 2, label: "testing" };
    case "pm":
      return { idx: 3, label: "pm review" };
    case "done":
      return { idx: 4, label: "merged" };
    case "rejected":
      return { idx: 4, label: "rejected" };
    default:
      return { idx: 0, label: status };
  }
}

const ARTIFACTS = [
  ["spec", "spec.md"],
  ["buildReport", "build-report.md"],
  ["testReport", "test-report.md"],
  ["testVerdict", "test-verdict.json"],
  ["pmVerdict", "pm-verdict.json"],
];

function featureSummary(feature) {
  const dir = join(cfg.workspace, "features", feature.id);
  const artifacts = {};
  let files = [];
  try {
    files = existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    files = [];
  }
  for (const [key, file] of ARTIFACTS) {
    artifacts[key] = files.includes(file)
      ? {
          file,
          mtime: mtimeOf(join(dir, file)),
          json: file.endsWith(".json") ? readJson(join(dir, file)) : null,
        }
      : null;
  }
  return {
    id: feature.id,
    title: feature.title,
    kind: feature.kind,
    milestone: feature.milestone,
    status: feature.status,
    reworks: feature.reworks ?? 0,
    nextStageOk: feature.nextStageOk ?? null,
    sessions: feature.sessions ?? {},
    stage: stageOf(feature.status),
    artifacts,
  };
}

function recentActivityFromMessages(messages, limit = 14) {
  if (!Array.isArray(messages)) return [];
  const items = [];
  // Messages arrive oldest-first; window on the NEWEST ones — on long builder
  // sessions, slicing from the front showed the session's opening minutes
  // forever (seen live: an optimizer mid-turn looked idle because the feed
  // was pinned to its first messages).
  for (const m of messages.slice(-40)) {
    const at = m.time?.completed ?? m.time?.streamed ?? m.time?.created ?? null;
    if (m.type === "idle" || m.type === "user") {
      if (m.type === "user") {
        const text = (m.content ?? [])
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join(" ");
        if (text.trim()) items.push({ at, kind: "prompt", text: clip(text, 160) });
      }
      continue;
    }
    for (const c of m.content ?? []) {
      if (c.type === "text" && c.text?.trim()) {
        items.push({ at, kind: "say", text: clip(c.text) });
      } else if (c.type === "tool") {
        const inp = c.state?.input ?? {};
        const desc =
          inp.filePath ?? inp.path ?? inp.command ?? inp.file_path ??
          inp.pattern ?? inp.url ?? inp.description ?? "";
        items.push({
          at,
          kind: "tool",
          text: clip(`${c.name}${desc ? `: ${desc}` : ""}`, 160),
          status: c.state?.status ?? null,
        });
      }
    }
  }
  return items.slice(0, limit);
}

function gitSummary() {
  const branches = git(cfg.tree, "for-each-ref refs/heads/devteam --format=%(refname:short)%09%(objectname:short)%09%(committerdate:iso8601-strict)%09%(contents:subject)")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, sha, date, ...subject] = line.split("\t");
      let ahead = null;
      let behind = null;
      if (name !== "devteam/main") {
        const counts = git(
          cfg.tree,
          `rev-list --left-right --count devteam/main...${name}`,
        ).split(/\s+/);
        if (counts.length === 2) {
          behind = Number(counts[0]);
          ahead = Number(counts[1]);
        }
      }
      return { name, sha, date, subject: subject.join("\t"), ahead, behind };
    });

  const commits = git(
    cfg.tree,
    `log --glob=refs/heads/devteam/* -n 20 --date=iso-local --pretty=format:%h%x09%ad%x09%d%x09%s`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [h, date, refs, ...subject] = line.split("\t");
      return { h, date, refs: (refs ?? "").trim(), subject: subject.join("\t") };
    });

  const devteamRepoCommits = git(cfg.devteam, "log -n 10 --date=iso-local --pretty=format:%h%x09%ad%x09%s")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [h, date, ...subject] = line.split("\t");
      return { h, date, subject: subject.join("\t") };
    });

  return { branches, commits, devteamRepoCommits };
}

async function activeTurnSummary(queue) {
  const hb = readJson(join(cfg.state, "heartbeat.json"));
  if (!hb) return null;
  const ageSeconds = Math.round((Date.now() - Date.parse(hb.at)) / 1000);
  // heartbeat action looks like "F-001/test"
  const [featureId, phase] = String(hb.action ?? "").split("/");
  const feature = (queue.features ?? []).find((f) => f.id === featureId) ?? null;
  const sessions = feature?.sessions ?? {};
  const roleKey = Object.entries(cfg.agents).find(
    ([, id]) => id === hb.agent,
  )?.[0];
  const sessionId = roleKey ? sessions[`${roleKey}Session`] : null;
  // Planner/optimizer turns are pipeline-level (no queue feature) — their
  // session ids live in state.json instead.
  const st = readJson(join(cfg.state, "state.json"), {});
  const fallbackSession =
    hb.agent === cfg.agents.planner ? st.plannerSession :
    hb.agent === cfg.agents.optimizer ? st.optimizerSession : null;
  const messages = await sessionMessages(sessionId ?? fallbackSession);
  let lastActivityAgoSeconds = null;
  let messageCount = Array.isArray(messages) ? messages.length : null;
  let inFlightSinceSeconds = null;
  let activityUnknown = false;
  const turnTokens = { input: 0, output: 0, reasoning: 0 };
  if (Array.isArray(messages)) {
    let latest = null;
    for (const m of messages) {
      const t = m.time?.completed ?? m.time?.streamed ?? m.time?.created ?? null;
      if (typeof t === "number" && (latest === null || t > latest)) latest = t;
      if (m.type === "assistant" && m.tokens) {
        turnTokens.input += m.tokens.input ?? 0;
        turnTokens.output += m.tokens.output ?? 0;
        turnTokens.reasoning += m.tokens.reasoning ?? 0;
      }
    }
    // The opencode API caps the visible window at ~50 messages and a KILLED
    // turn's messages can be pruned afterwards — for any session with real
    // history the newest visible message can be hours old while the model is
    // actively streaming (seen live 2026-11-14: "model idle 49h" while the
    // builder was mid-call; the same session had read fresh 20 min earlier
    // and its window shrank back after the kill). A SMALL activity age is
    // truth; a LARGE one is NOT evidence of idleness — the orchestrator's
    // 25-min inactivity killer would already have ended the turn. Beyond 30
    // min of claimed idleness, or when the window is saturated, report
    // unknown instead of a false idle number.
    if (latest !== null) {
      const agoSec = Math.max(0, Math.round((Date.now() - latest) / 1000));
      if (messageCount >= 50 || agoSec > 1800) {
        activityUnknown = true;
        lastActivityAgoSeconds = null;
      } else {
        lastActivityAgoSeconds = agoSec;
      }
    }
    // Newest assistant message without a completion time = a model call in
    // flight right now. Surfacing it answers "is it doing anything?" during
    // long single requests, where the feed is legitimately quiet. Same
    // distrust rule as above: an in-flight claim older than the turn timeout
    // is a killed call's abandoned message, not a live call.
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.type === "assistant" && !m.time?.completed && m.time?.created) {
        const since = Math.max(0, Math.round((Date.now() - m.time.created) / 1000));
        if (since <= 7_200) inFlightSinceSeconds = since;
        break;
      }
      if (m.type === "assistant" && m.time?.completed) break;
    }
  }
  return {
    featureId: featureId ?? null,
    phase: phase ?? null,
    agent: hb.agent,
    pid: hb.pid,
    heartbeatAt: hb.at,
    ageSeconds,
    sessionId,
    lastActivityAgoSeconds,
    activityUnknown,
    messageCount,
    inFlightSinceSeconds,
    turnTokens,
    throughput: throughputFromMessages(messages),
    recent: recentActivityFromMessages(messages),
    alive: ageSeconds < 600,
  };
}

function logTail(lines = 45) {
  try {
    const raw = readFileSync(join(cfg.state, "logs", "orchestrator.log"), "utf8");
    return raw.split(/\r?\n/).filter(Boolean).slice(-lines);
  } catch {
    return [];
  }
}

/**
 * Parse the approved build plan into a milestone roadmap. Plans live under
 * docs/superpowers/plans/ in the worktree; the dev team rewrites the
 * per-milestone `**Status (date): …**` / `**Review (date): …**` lines as it
 * works, so re-reading the newest plan on every request keeps the roadmap
 * live — if the PM or planner edits the plan, the dashboard reflects it on
 * the next poll. A plan without `#### M#.` milestone headings (or no plan at
 * all) simply yields an empty roadmap — the UI says so honestly.
 */
function roadmapSummary(queue) {
  let milestones = [];
  try {
    const plansDir = join(cfg.tree, "docs", "superpowers", "plans");
    const planFile = readdirSync(plansDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .at(-1);
    if (!planFile) throw new Error("no build plan yet");
    const text = readFileSync(join(plansDir, planFile), "utf8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const h = lines[i].match(/^#### (M[\d.]+)\. (.*)$/);
      if (!h) continue;
      const m = {
        id: h[1].trim(),
        title: h[2].trim(),
        status: null,
        statusAt: null,
        review: null,
        reviewAt: null,
        features: [],
      };
      for (let j = i + 1; j < Math.min(i + 80, lines.length); j++) {
        if (/^#{3,4} /.test(lines[j])) break;
        if (!m.status) {
          const s = lines[j].match(/^\*\*Status \(([^)]*)\): (.+?)\.?\*\*/);
          if (s) {
            m.statusAt = s[1];
            m.status = s[2];
          }
        }
        if (!m.review) {
          const r = lines[j].match(/\*\*Review \(([^)]*)\): ([^*]+)\*\*/);
          if (r) {
            m.reviewAt = r[1];
            m.review = r[2];
          }
        }
      }
      milestones.push(m);
    }
  } catch {
    milestones = [];
  }

  // Attach queue features to their milestones (loose id match: "M4" ≈ "M4").
  const norm = (s) => String(s ?? "").trim().toUpperCase().replace(/\.0$/, "");
  for (const f of queue.features ?? []) {
    const t = milestones.find((m) => norm(m.id) === norm(f.milestone));
    if (t) {
      t.features.push({ id: f.id, title: f.title, status: f.status, reworks: f.reworks ?? 0 });
    }
  }

  // Derive display state.
  for (const m of milestones) {
    const st = (m.status ?? "").toLowerCase();
    const approved = m.review && /approved/i.test(m.review);
    const doneFeatures = m.features.length > 0 && m.features.every((f) => ["done", "rejected"].includes(f.status));
    const activeFeatures = m.features.some((f) => !["done", "rejected"].includes(f.status));
    if (approved || st.startsWith("complete") || (doneFeatures && st.startsWith("code-complete") && approved)) {
      m.state = "done";
    } else if (st.startsWith("code-complete")) {
      m.state = "review";
    } else if (activeFeatures) {
      m.state = "active";
    } else {
      m.state = "queued";
    }
  }
  return milestones;
}

// OpenCode token/cost usage across the dev team's sessions (cached 5 s).
let usageCache = { at: 0, data: null };
async function teamUsage() {
  if (Date.now() - usageCache.at < 5000) return usageCache.data;
  const list = await ocApi("/api/session");
  if (Array.isArray(list)) {
    const agg = { sessions: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cost: 0 };
    for (const s of list) {
      if (!/^gv-/.test(String(s.agent ?? ""))) continue;
      agg.sessions++;
      agg.input += s.tokens?.input ?? 0;
      agg.output += s.tokens?.output ?? 0;
      agg.reasoning += s.tokens?.reasoning ?? 0;
      agg.cacheRead += s.tokens?.cache?.read ?? 0;
      agg.cost += s.cost ?? 0;
    }
    usageCache = { at: Date.now(), data: agg };
    return agg;
  }
  return usageCache.data;
}

/** Is the orchestrator mid-backoff? A later success line cancels it. */
function backoffState() {
  try {
    const raw = readFileSync(join(cfg.state, "logs", "orchestrator.log"), "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/finished in|APPROVED & MERGED|session .* recorded/.test(lines[i])) return null;
      const m = lines[i].match(/^\[([^\]]+)\].*backing off (\d+)s \(level (\d+)\)/);
      if (m) {
        const until = Date.parse(m[1]) + Number(m[2]) * 1000;
        return {
          until: new Date(until).toISOString(),
          level: Number(m[3]),
          active: until > Date.now(),
        };
      }
    }
  } catch {
    /* no log */
  }
  return null;
}

// ---------------------------------------------------------------- api health
// Derived from OBSERVED traffic only — never synthetic probes. The dashboard
// holds no API keys and must not spend tokens probing the provider; health is
// what the traffic itself shows.

/**
 * Effective throughput per assistant message: generated tokens (output +
 * reasoning) over the message's created→completed wall time. Includes tool
 * calls executed inside the message, so it under-reads pure generation speed —
 * that is the honest number.
 */
function throughputFromMessages(messages, n = 24) {
  if (!Array.isArray(messages)) return null;
  const samples = [];
  for (const m of messages) {
    if (m.type !== "assistant" || !m.tokens) continue;
    const t0 = m.time?.created;
    const t1 = m.time?.completed ?? m.time?.streamed;
    if (typeof t0 !== "number" || typeof t1 !== "number" || t1 <= t0) continue;
    const durSec = (t1 - t0) / 1000;
    const out = (m.tokens.output ?? 0) + (m.tokens.reasoning ?? 0);
    samples.push({
      at: new Date(t1).toISOString(),
      durSec: Math.round(durSec * 10) / 10,
      outTokens: out,
      tokPerSec: Math.round((out / durSec) * 10) / 10,
    });
  }
  if (!samples.length) return null;
  const recent = samples.slice(-10);
  const avg = recent.reduce((s, x) => s + x.tokPerSec, 0) / recent.length;
  const lat = recent.reduce((s, x) => s + x.durSec, 0) / recent.length;
  return {
    samples: samples.slice(-n),
    lastTokPerSec: samples[samples.length - 1].tokPerSec,
    avgTokPerSec: Math.round(avg * 10) / 10,
    avgLatencySec: Math.round(lat * 10) / 10,
    requests: samples.length,
  };
}

const FAIL_NAMES = {
  rate_limit: "rate limited (429)",
  timeout: "turn timeout",
  quota: "quota exhausted (402)",
  network: "network error",
  silent_failure: "silent failure",
  unknown: "unknown error",
  cancelled: "cancelled",
};

/**
 * Provider status + per-call event history from the orchestrator log (turn
 * completions and classified failures ARE the observed API traffic).
 */
function providerHealth() {
  const lines = logTail(600);
  const events = [];
  const hourAgo = Date.now() - 3_600_000;
  const lastHour = { ok: 0, rateLimit: 0, timeout: 0, quota: 0, network: 0 };
  let status = null;
  for (const raw of lines) {
    const m = raw.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (!m) continue;
    const at = m[1];
    const msg = m[2];
    const t = Date.parse(at);
    let ev = null;
    let fin;
    if ((fin = msg.match(/finished in (\d+)s/))) {
      ev = { kind: "ok", label: `call completed (${fin[1]}s)` };
      if (t > hourAgo) lastHour.ok++;
    } else if ((fin = msg.match(/failed \((\w+)\) after (\d+)s/))) {
      const cls = fin[1];
      ev = {
        kind: cls === "rate_limit" ? "warn" : "bad",
        label: `${FAIL_NAMES[cls] ?? cls} after ${fin[2]}s`,
      };
      if (t > hourAgo) {
        if (cls === "rate_limit") lastHour.rateLimit++;
        else if (cls === "timeout") lastHour.timeout++;
        else if (cls === "quota") lastHour.quota++;
        else lastHour.network++;
      }
    } else if (/backing off (\d+)s \(level (\d+)\)/.test(msg)) {
      const b = msg.match(/backing off (\d+)s \(level (\d+)\)/);
      ev = { kind: "warn", label: `backoff ${b[1]}s (level ${b[2]})` };
    } else if (/HALT/.test(msg)) {
      ev = { kind: "bad", label: clip(msg, 90) };
    } else {
      continue;
    }
    ev.at = at;
    events.push(ev);
    // Status = newest deciding event (each match overwrites; the file is
    // scanned oldest→newest), unless it is stale enough that a turn is
    // presumably in flight again.
    if (t) {
      if (ev.kind === "ok") {
        status = { state: "ok", label: "healthy", detail: `last call completed ${fin[1]}s`, at };
      } else if (/backing off/.test(ev.label)) {
        status = { state: "degraded", label: "rate limited", detail: `backoff running (level ${b[2]})`, at };
      } else if (ev.label.startsWith("rate limited")) {
        status = { state: "degraded", label: "rate limited", detail: `last call 429'd after ${fin[2]}s`, at };
      } else if (ev.label.startsWith("quota")) {
        status = { state: "degraded", label: "quota exhausted", detail: "402 — parked, auto-retrying", at };
      } else if (/HALT/.test(msg)) {
        status = { state: "down", label: "halted", detail: clip(msg, 80), at };
      } else {
        status = { state: "degraded", label: "errors", detail: ev.label, at };
      }
    }
  }
  // A stale status (nothing API-related for 10+ min) means a call is likely
  // in flight — surface that honestly instead of a stale verdict.
  if (status && Date.now() - Date.parse(status.at) > 600_000) {
    const agoMin = Math.round((Date.now() - Date.parse(status.at)) / 60_000);
    status = {
      state: "ok",
      label: "in flight",
      detail: `last classified event ${agoMin > 1440 ? `${Math.round(agoMin / 1440)} d` : `${agoMin} min`} ago`,
      at: status.at,
    };
  }
  return {
    status: status ?? { state: "unknown", label: "no data", detail: "no API traffic in the log yet", at: null },
    lastHour,
    events: events.slice(-10).reverse(),
  };
}

/** Incident notes (workspace\review-notes\*.md) — newest first, cap 10. */
function reviewNotesSummary() {
  try {
    const dir = join(cfg.workspace, "review-notes");
    return readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse()
      .slice(0, 10)
      .map((f) => ({ file: f, at: statSync(join(dir, f)).mtime.toISOString() }));
  } catch {
    return [];
  }
}

/** Newest orchestrator-log timestamp per failure kind (for streak staleness). */
function failStreakNewest(lines) {
  const newest = {};
  for (const raw of lines) {
    const t = raw.match(/^\[([^\]]+)\]/);
    if (!t) continue;
    const k = raw.match(/failed \((\w+)\) after|Recoverable failure \((\w+)\)|Repeat failure \((\w+)\)/);
    if (!k) continue;
    const kind = k[1] ?? k[2] ?? k[3];
    if (newest[kind] === undefined || t[1] > newest[kind]) newest[kind] = t[1];
  }
  return newest;
}

/**
 * Quota outage intervals from the orchestrator log: a HALT (quota) starts one
 * (a halt more than an hour after the previous halt starts a NEW outage; the
 * 10-17-min park/re-park cycle between them is ONE outage), and the first
 * successful turn afterwards ends it. An outage with no success yet is the
 * CURRENT one (end null). This is the "time lost to quota" figure — dahl
 * parks are token-free but nothing progresses during them.
 */
function quotaOutages(lines) {
  const outages = [];
  let cur = null;
  for (const raw of lines) {
    const t = (raw.match(/^\[([^\]]+)\]/) ?? [])[1];
    if (!t) continue;
    if (/HALT \(quota\)/.test(raw)) {
      if (!cur || Date.parse(t) - Date.parse(cur.lastHalt) > 3_600_000) {
        if (cur) outages.push(cur);
        cur = { start: t, lastHalt: t, end: null, recoveryAt: null };
      } else {
        cur.lastHalt = t;
        cur.recoveryAt = null; // failed again — not recovered
      }
    } else if (cur && / gv-\w+ finished in /.test(raw)) {
      cur.end = t;
      outages.push(cur);
      cur = null;
    } else if (cur && !cur.recoveryAt && / gv-\w+ turn \(session:/.test(raw)) {
      // A turn STARTED after the last quota halt: the provider is answering
      // again (these runs take 20-60 min, so the outage window stays open
      // until the turn LANDS — but "NOW" would be a lie while it runs).
      cur.recoveryAt = t;
    }
  }
  if (cur) outages.push(cur);
  const hoursOf = (o) => ((Date.parse(o.end ?? new Date().toISOString()) - Date.parse(o.start)) / 3_600_000);
  const closed = outages.filter((o) => o.end && hoursOf(o) >= 0.05);
  const open = outages.find((o) => !o.end) ?? null;
  return {
    count: closed.length + (open ? 1 : 0),
    totalHours: closed.reduce((a, o) => a + hoursOf(o), 0),
    last: closed.length ? { start: closed.at(-1).start, end: closed.at(-1).end, hours: hoursOf(closed.at(-1)) } : null,
    current: open
      ? { start: open.start, hours: hoursOf(open), recovering: !!open.recoveryAt, recoveryAt: open.recoveryAt }
      : null,
    recent: outages.slice(-5).map((o) => ({ start: o.start, end: o.end, hours: hoursOf(o) })),
  };
}

/**
 * API reliability stats from the orchestrator log (window = whatever the log
 * holds, ~1-2 weeks): a failure cluster (consecutive failed turns) followed by
 * the next success is a "degraded window" — the minutes between are lost time.
 * Attributed per start-day and to the dominant failure kind per window. Quota
 * is EXCLUDED here — the Grant & quota panel owns it; counting the same parked
 * hours in both panels would double the loss.
 */
function apiStats(lines) {
  const windows = [];
  let open = null;
  const okDays = {};
  const failKinds = {};
  let okTurns = 0;
  let durSum = 0;
  let durN = 0;
  let firstAt = null;
  for (const raw of lines) {
    const t = (raw.match(/^\[([^\]]+)\]/) ?? [])[1];
    if (!t) continue;
    if (!firstAt) firstAt = t;
    let m;
    if ((m = raw.match(/ gv-\w+ finished in (\d+)s/))) {
      okDays[t.slice(0, 10)] = (okDays[t.slice(0, 10)] ?? 0) + 1;
      okTurns++;
      durSum += Number(m[1]);
      durN++;
      if (open) {
        windows.push({ start: open.start, end: t, kinds: open.kinds });
        open = null;
      }
    } else if ((m = raw.match(/failed \((\w+)\) after (\d+)s/))) {
      const kind = m[1];
      if (kind !== "quota") {
        if (!open) open = { start: t, kinds: {}, recoveryAt: null };
        open.kinds[kind] = (open.kinds[kind] ?? 0) + 1;
        open.recoveryAt = null; // failed again — not recovered
      }
      failKinds[kind] = (failKinds[kind] ?? 0) + 1;
    } else if (open && !open.recoveryAt && / gv-\w+ turn \(session:/.test(raw)) {
      // A turn started after the failure cluster: provider answering again —
      // the window stays open until the turn lands, but the UI must say
      // "recovering", not "degraded NOW" (seen live 2026-11-14).
      open.recoveryAt = t;
    }
  }
  const durOf = (w) => (Date.parse(w.end ?? new Date().toISOString()) - Date.parse(w.start)) / 60000;
  const downtimeByKind = {};
  for (const w of windows) {
    const dominant = Object.entries(w.kinds).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "unknown";
    downtimeByKind[dominant] = (downtimeByKind[dominant] ?? 0) + durOf(w);
  }
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    days.push({
      date: d,
      ok: okDays[d] ?? 0,
      degradedMin: Math.round(windows.filter((w) => w.start.slice(0, 10) === d).reduce((a, w) => a + durOf(w), 0)),
    });
  }
  return {
    windowDays: firstAt ? Math.max(1, Math.round((Date.now() - Date.parse(firstAt)) / 86_400_000)) : null,
    okTurns,
    avgTurnSec: durN ? Math.round(durSum / durN) : null,
    failKinds,
    selfHealed: windows.length,
    degradedOngoing: open
      ? { start: open.start, min: Math.round(durOf(open)), recovering: !!open.recoveryAt, recoveryAt: open.recoveryAt }
      : null,
    downtimeByKind,
    days,
  };
}

/**
 * Coalesce + cache for summary(): the page polls every 3 s, but a rebuild is
 * expensive (git execs + OpenCode API + full-log scans) and takes 10-30 s
 * while an agent turn is mid-flight — concurrent polls piled up and the
 * dom-check raced the first render (seen live 2026-11-14: placeholders read
 * as failures while render #1 landed mid-check-sequence). Concurrent callers
 * share one in-flight build; a finished build is reused for 5 s or until the
 * orchestrator log/state actually changes, whichever is later.
 */
let summaryCache = { at: 0, sig: "", data: null, promise: null };

async function summary() {
  const logPath = join(cfg.state, "logs", "orchestrator.log");
  let sig = "";
  try {
    sig = `${statSync(logPath).mtimeMs}|${statSync(join(cfg.state, "state.json")).mtimeMs}`;
  } catch {
    sig = `${Date.now()}`;
  }
  if (summaryCache.data && summaryCache.sig === sig && Date.now() - summaryCache.at < 5_000) {
    return summaryCache.data;
  }
  if (summaryCache.promise) return summaryCache.promise;
  const build = buildSummary()
    .then((d) => {
      summaryCache = { at: Date.now(), sig, data: d, promise: null };
      return d;
    })
    .catch((e) => {
      summaryCache.promise = null;
      throw e;
    });
  summaryCache.promise = build;
  return build;
}

async function buildSummary() {
  const state = readJson(join(cfg.state, "state.json"), {});
  const queue = readJson(join(cfg.workspace, "queue.json"), {
    features: [],
  });
  const e2e = readJson(join(cfg.state, "e2e-latest.json"));
  const today = new Date().toISOString().slice(0, 10);
  // Wide enough for weeks of runtime; the log is ~4-5k lines over 10 days.
  const logLines = logTail(20000);
  const turnsToday = logLines.filter(
    (l) => l.startsWith(`[${today}`) && /finished in/.test(l),
  ).length;
  const [usage, active] = await Promise.all([teamUsage(), activeTurnSummary(queue)]);
  return {
    now: new Date().toISOString(),
    roadmap: roadmapSummary(queue),
    models: cfg.models ?? {},
    agents: cfg.agents ?? {},
    e2eAt: mtimeOf(join(cfg.state, "e2e-latest.json")),
    usage,
    api: providerHealth(),
    backoff: backoffState(),
    turnsToday,
    // When each failure streak's kind LAST actually failed — the streak
    // counters themselves only clear at the next terminal feature, so a
    // multi-day feature keeps an old storm's count alive and the chip would
    // read as a current emergency (seen live 2026-11-12: "unknown ×12" from
    // the 11-11 ECONNRESET storm while F-016 cycled build→test→PM rework).
    failStreakNewest: failStreakNewest(logLines),
    // Grant accounting comes from state (run.mjs grantAccount); outages are
    // reconstructed here from the log so they survive state resets.
    quotaOutages: quotaOutages(logLines),
    apiStats: apiStats(logLines),
    pipeline: {
      halted: state.halted ?? null,
      cyclesDone: state.cyclesDone ?? 0,
      featuresDone: state.featuresDone ?? 0,
      featuresSinceOptimizer: state.featuresSinceOptimizer ?? 0,
      startedAt: state.startedAt ?? null,
      failStreak: state.failStreak ?? {},
      plannerBlockedUntil: state.plannerBlockedUntil ?? null,
      tokensSinceOptimizer: state.tokensSinceOptimizer ?? 0,
      grant: state.grant ?? null,
    },
    notes: reviewNotesSummary(),
    active,
    features: (queue.features ?? []).map(featureSummary),
    git: gitSummary(),
    e2e: e2e,
    log: logTail(),
  };
}

// ---------------------------------------------------------------- server

// Read-only artifact endpoint. Strict whitelist: only the known handoff files
// of a syntactically-valid feature id, from the features dir. Nothing else is
// reachable, so there is no path traversal.
const READABLE_FILES = new Set([
  "spec.md",
  "build-report.md",
  "test-report.md",
  "test-verdict.json",
  "pm-verdict.json",
  "orchestrator-gate-failure.txt",
]);

const server = http.createServer(async (req, res) => {
  if (req.url.startsWith("/api/file?")) {
    const u = new URL(req.url, "http://127.0.0.1");
    const feature = u.searchParams.get("feature") ?? "";
    const name = u.searchParams.get("name") ?? "";
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(feature) || !READABLE_FILES.has(name)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("forbidden");
      return;
    }
    try {
      const text = readFileSync(
        join(cfg.workspace, "features", feature, name),
        "utf8",
      );
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf8",
        "cache-control": "no-store",
      });
      res.end(text);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
    return;
  }
  if (req.url.startsWith("/api/note?")) {
    const u = new URL(req.url, "http://127.0.0.1");
    const name = u.searchParams.get("name") ?? "";
    if (!/^[\w.-]+-[\w-]+\.md$/.test(name) || name.includes("..")) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("forbidden");
      return;
    }
    try {
      const text = readFileSync(join(cfg.workspace, "review-notes", name), "utf8");
      res.writeHead(200, { "content-type": "text/plain; charset=utf8", "cache-control": "no-store" });
      res.end(text);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
    return;
  }
  if (req.url === "/api/summary") {
    let body;
    try {
      body = JSON.stringify(await summary());
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    res.end(body);
    return;
  }
  if (req.url === "/" || req.url.startsWith("/index")) {
    // Read per request: the file is tiny and this makes UI edits live-reload
    // on the next browser refresh without restarting the server.
    try {
      const html = readFileSync(join(rootDir, "dashboard", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf8", "cache-control": "no-store" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(err));
    }
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

server.on("error", (err) => {
  if (err?.code === "EADDRINUSE") {
    console.log(`Dashboard already running at http://127.0.0.1:${PORT}`);
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Dev-team dashboard: http://${HOST}:${PORT}  (Ctrl+C to stop)`);
});
