import { spawn, spawnSync, execSync } from "node:child_process";

/**
 * Thin wrapper around `opencode run` (headless).
 *
 * Contract notes (verified empirically against opencode v2.2.5 on Windows):
 * - `--format json` emits NDJSON events: {"type":"step_start"|"text"|"tool_use"|"step_finish"|..., "sessionID", "part"}.
 *   The assistant text is the concatenation of all `type==="text"` parts' `part.text`.
 *   IMPORTANT: opencode run may buffer stdout until the turn ends when stdout
 *   is a pipe — stdout is NOT a liveness signal. Liveness is polled from the
 *   service API (see pollSessionActivity).
 * - Prompts MUST be delivered via stdin. Passing them as a positional argv
 *   through `cmd /c` truncates at the first newline (the agent then sees only
 *   the first line — verified live). stdin delivers multi-line prompts intact
 *   (verified live).
 * - `--session <id>` continues an existing session (or creates it if missing) —
 *   this is how interrupted turns are resumed after rate limits or a PC restart.
 * - `--auto` auto-approves permissions not explicitly denied; our agents carry
 *   their own deny rules (images, git push) in their agent definitions.
 */

export function classifyError(text, exitCode) {
  const t = String(text ?? "");
  if (/rate.?limit|429|too many requests|resource.?exhausted|quota.*(exceed|reach)|retry-after|free.?tier.*(limit|exhaust)/i.test(t)) {
    return "rate_limit";
  }
  // Quota GRANT exhausted (402): a paid/free token allowance is used up.
  // Unlike a 429 rate limit there is nothing to retry now — only time (grant
  // reset) or the human (top-up / provider switch) restores service.
  if (/402|insufficient_quota|available tokens exhausted|quota.*(exhaust|used up)/i.test(t)) {
    return "quota";
  }
  if (/401|403|unauthorized|forbidden|invalid.{0,12}(api.?key|credential)|api.?key.*(invalid|not valid|missing)|authentication/i.test(t)) {
    return "auth";
  }
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network|socket hang up|fetch failed|getaddrinfo/i.test(t)) {
    return "network";
  }
  if (/context (window|length)|maximum context|token limit|too many tokens|prompt is too long/i.test(t)) {
    return "context";
  }
  if (exitCode !== 0 && t.trim().length === 0) {
    return "silent_failure";
  }
  return "unknown";
}

/** Quote one argv token for cmd.exe's command line. */
function quoteForCmd(arg) {
  return /[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg;
}

export function backoffMs(config, errorClass, level) {
  const b = config.backoff ?? {};
  if (errorClass === "rate_limit") {
    const base = b.rateLimitBaseMs ?? 300_000;
    const max = b.rateLimitMaxMs ?? 3_600_000;
    const ms = Math.min(max, base * 2 ** Math.max(0, level - 1));
    return ms + Math.floor(Math.random() * 60_000); // jitter
  }
  return b.errorBaseMs ?? 60_000;
}

/** Track live opencode children so the orchestrator can kill them on exit. */
const activeChildren = new Set();

export function killAllChildren() {
  for (const child of activeChildren) {
    try {
      execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: "ignore" });
    } catch {
      /* already gone */
    }
  }
  activeChildren.clear();
}

/**
 * Query the service for the last activity time of a session. Returns
 * { completedAt, inflightCreated, inflightOut } (ms + token counts) or null if
 * the API is unavailable. Uses `opencode api` so it works against the user's
 * shared background service without auth plumbing.
 *
 * Progress is defined honestly: a FINISHED message counts, and an in-flight
 * message counts only while its output tokens keep growing. A request that
 * sits hung inside opencode's provider-retry loop refreshes nothing — seen
 * live 2026-11-06: a turn stalled 36 min on a wedged provider call while the
 * poll kept the turn looking alive.
 */
export function pollSessionActivity(sessionId) {
  if (!sessionId) return null;
  try {
    const r = spawnSync("cmd", ["/c", `opencode api get /api/session/${sessionId}/message`], {
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
      // Long sessions exceed spawnSync's 1 MB default and the poll would
      // silently fail — which would freeze the liveness timer and kill
      // healthy turns as "inactivity".
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) return null;
    const parsed = JSON.parse(r.stdout ?? "{}");
    const messages = parsed?.data;
    if (!Array.isArray(messages)) return null;
    let completedAt = null;
    let inflightCreated = null;
    let inflightOut = null;
    for (const m of messages) {
      if (m?.type !== "assistant") continue;
      const done = m?.time?.completed;
      if (typeof done === "number") {
        if (completedAt === null || done > completedAt) completedAt = done;
        continue;
      }
      // In-flight assistant message: track its streamed token volume.
      const created = m?.time?.created;
      if (typeof created === "number") {
        const out = (m?.tokens?.output ?? 0) + (m?.tokens?.reasoning ?? 0);
        if (
          inflightCreated === null ||
          created > inflightCreated ||
          (created === inflightCreated && (inflightOut === null || out > inflightOut))
        ) {
          inflightCreated = created;
          inflightOut = out;
        }
      }
    }
    return { completedAt, inflightCreated, inflightOut };
  } catch {
    return null;
  }
}

/**
 * F-055 (PROP-37): cached-input tokens from ONE provider response message.
 * The provider reports context-cache hits in its response usage -- PROP-37's
 * citation is the OpenAI-compatible `usage.prompt_tokens_details.cached_tokens`;
 * opencode also normalizes the same accounting onto the message's tokens
 * (cache-read variants). The plausible field locations are read ONCE here and
 * the largest finite non-negative value wins: both shapes report the same
 * accounting, so the max never double-counts, and an absent location
 * contributes nothing. Tolerance of absence is the contract (PROP-37: the
 * dahl router may strip the field -- unknown until measured -- so a missing
 * field must read 0, never break). Cache WRITES (tokens.cache.write) are
 * cache creation, not hits, and are deliberately ignored. Malformed shapes
 * (string, NaN/Infinity, negative) contribute 0. Pure: message in, number out.
 */
export function cachedInputFromMessage(m) {
  const candidates = [
    m?.tokens?.cache?.read,
    m?.tokens?.cacheRead,
    m?.tokens?.cache_read,
    m?.tokens?.cached,
    m?.tokens?.cachedInput,
    m?.usage?.prompt_tokens_details?.cached_tokens,
    m?.provider?.usage?.prompt_tokens_details?.cached_tokens,
  ];
  let best = 0;
  for (const v of candidates) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0 && v > best) best = v;
  }
  return best;
}

/**
 * Pure per-request usage summation over a finished session's message list
 * (the /api/session/<id>/message payload's `data` array). Each assistant
 * message is one model request -- the per-request granularity PROP-31 (via
 * F-020) analyzed. Sums the per-request deltas and adds F-055's per-request
 * observability fields:
 *   requestCount    - assistant messages carrying a tokens object (one per
 *                     model call); the per-request delta count
 *   maxRequestInput - the fattest single request's input (0 when none)
 *   cachedInput     - summed cached-input tokens (PROP-37, via
 *                     cachedInputFromMessage) -- 0 when the provider reports
 *                     none, absence tolerated
 * All sums are session-cumulative, exactly like the pre-existing
 * input/output/reasoning sums. Non-assistant and token-less messages
 * contribute nothing; a non-array input yields the zero sum.
 */
export function sumSessionUsage(messages) {
  const sum = { input: 0, output: 0, reasoning: 0, requestCount: 0, maxRequestInput: 0, cachedInput: 0 };
  if (!Array.isArray(messages)) return sum;
  for (const m of messages) {
    if (m?.type !== "assistant" || !m.tokens) continue;
    sum.input += m.tokens.input ?? 0;
    sum.output += m.tokens.output ?? 0;
    sum.reasoning += m.tokens.reasoning ?? 0;
    sum.requestCount += 1;
    const inReq = m.tokens.input;
    if (typeof inReq === "number" && Number.isFinite(inReq) && inReq > sum.maxRequestInput) {
      sum.maxRequestInput = inReq;
    }
    sum.cachedInput += cachedInputFromMessage(m);
  }
  return sum;
}

/**
 * Sum the token usage of a finished session (all assistant messages; one
 * message per model request). Returns the session-cumulative
 * { input, output, reasoning, requestCount, maxRequestInput, cachedInput }
 * (F-055: the last three are the PROP-31/PROP-37 per-request observability
 * fields sumSessionUsage computes) or null if the API is unavailable.
 * Used to attribute token spend to each turn as it ends.
 */
export function sessionTokens(sessionId) {
  if (!sessionId) return null;
  try {
    const r = spawnSync("cmd", ["/c", `opencode api get /api/session/${sessionId}/message`], {
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024, // long sessions exceed spawnSync's 1 MB default
    });
    if (r.status !== 0) return null;
    const messages = JSON.parse(r.stdout ?? "{}")?.data;
    if (!Array.isArray(messages)) return null;
    return sumSessionUsage(messages);
  } catch {
    return null;
  }
}

/**
 * Run one agent turn. Resolves when the opencode process exits.
 * options: { config, agent, prompt, sessionId?, model?, turnTimeoutMs?,
 *            inactivityTimeoutMs?, onEvent? }
 */
export function runAgentTurn(options) {
  const { config, agent, prompt, sessionId, onEvent, onLiveness } = options;
  const turnTimeoutMs = options.turnTimeoutMs ?? config.turnTimeoutMs ?? 2_700_000;
  const inactivityTimeoutMs = options.inactivityTimeoutMs ?? config.inactivityTimeoutMs ?? 1_500_000;

  const args = ["opencode", "run", "--agent", agent, "--format", "json", "--auto"];
  if (sessionId) args.push("--session", sessionId);
  const modelId = options.model ?? config.models?.[agent.replace(/^gv-/, "")] ?? config.models?.default;
  if (modelId) args.push("--model", modelId);

  return new Promise((resolve) => {
    // The process command line must carry the project path: the key-manager
    // dashboard matches team processes by command line, and a bare
    // `opencode run ...` is invisible to it (an orphaned agent session could
    // then never be found or stopped). Build ONE cmd command string: passing
    // `cd /d "..." &&` as a separate argv element made Node escape the inner
    // quotes as `\"`, which cmd.exe rejects with "The filename, directory
    // name, or volume label syntax is incorrect." (overnight halt 2026-12-01).
    const command = `cd /d ${quoteForCmd(config.tree)} && ${args.map(quoteForCmd).join(" ")}`;
    const child = spawn("cmd", ["/c", command], {
      cwd: config.tree,
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GV_DEVTEAM_HEADLESS: "1" },
    });
    activeChildren.add(child);

    const startedAt = Date.now();
    let outBuf = "";
    let errBuf = "";
    const events = [];
    const textParts = [];
    let resolvedSessionId = sessionId ?? null;
    let killed = false;
    let killReason = null;
    let settled = false;

    // The prompt goes over stdin — multi-line safe (argv is NOT).
    child.stdin.setEncoding?.("utf8");
    child.stdin.write(prompt);
    child.stdin.end();

    // Liveness: poll the service API for session activity. stdout is buffered
    // by opencode run and cannot be trusted as a heartbeat.
    let lastActivity = Date.now();
    let lastInflightCreated = null;
    let lastInflightOut = null;
    const poller = setInterval(() => {
      if (settled) return;
      try {
        onLiveness?.();
      } catch {
        /* heartbeat is best-effort */
      }
      const svc = pollSessionActivity(resolvedSessionId);
      if (svc) {
        if (svc.completedAt) lastActivity = Math.max(lastActivity, svc.completedAt);
        if (svc.inflightCreated != null) {
          // In-flight request: only GROWING token output is progress. A hung
          // request (provider accepted, streams nothing) refreshes nothing and
          // must not keep the turn alive — the 25-min window then kills it.
          if (svc.inflightCreated !== lastInflightCreated) {
            lastInflightCreated = svc.inflightCreated;
            lastInflightOut = svc.inflightOut ?? 0;
          } else if (svc.inflightOut != null && svc.inflightOut > (lastInflightOut ?? 0)) {
            lastInflightOut = svc.inflightOut;
            lastActivity = Date.now(); // tokens are flowing
          }
        }
      }
      if (Date.now() - lastActivity > inactivityTimeoutMs) {
        finish("inactivity");
      }
    }, 240_000);

    // Hard turn deadline. Previously turnTimeoutMs was accepted but never
    // enforced — a turn stuck in opencode's internal retry loop kept the
    // session "active" and ran for 5+ hours. No turn may exceed the deadline.
    const hardTimer = setInterval(() => {
      if (!settled && Date.now() - startedAt > turnTimeoutMs) {
        finish("timeout");
      }
    }, 60_000);

    function finish(reason) {
      if (settled) return;
      killed = true;
      killReason = reason;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      // Hard-kill the whole tree immediately (cmd.exe → opencode). Missing
      // this leaves a grandchild holding the stdio pipes open, in which case
      // "close" never fires — so settle unconditionally on a grace timer
      // instead of trusting the close event.
      try {
        execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: "ignore", timeout: 10_000 });
      } catch {
        /* already gone */
      }
      setTimeout(() => {
        // Destroy our ends of the pipes: if a grandchild survived the tree
        // kill it keeps them open, and node then never exits after main()
        // returns (seen live: 31 min of idle pipeline with the process
        // hanging on a dead turn's pipe).
        try {
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
        } catch {
          /* ignore */
        }
        settle({
          ok: false,
          exitCode: null,
          sessionId: resolvedSessionId,
          text: textParts.join(""),
          stderr: `${errBuf}\n[turn ${reason} — killed by orchestrator]`,
          events,
          killed: true,
          killReason: reason,
          errorClass: reason,
          durationMs: Date.now() - startedAt,
        });
      }, 10_000);
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      outBuf += chunk;
      let idx;
      while ((idx = outBuf.indexOf("\n")) >= 0) {
        const line = outBuf.slice(0, idx).trim();
        outBuf = outBuf.slice(idx + 1);
        if (!line) continue;
        let evt = null;
        try {
          evt = JSON.parse(line);
        } catch {
          continue;
        }
        events.push(evt);
        if (evt.sessionID && !resolvedSessionId) resolvedSessionId = evt.sessionID;
        if (evt.type === "text" && evt.part?.text) textParts.push(evt.part.text);
        if (evt.type === "error") errBuf += `\n[error event] ${JSON.stringify(evt)}`;
        onEvent?.(evt);
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      errBuf += chunk;
    });

    child.on("close", (code) => {
      const combined = `${textParts.join("")}\n${errBuf}`;
      const hadErrorEvent = events.some((e) => e.type === "error");
      const errorClass = killReason
        ? killReason
        : code === 0 && !hadErrorEvent
          ? "none"
          : classifyError(combined, code);
      settle({
        ok: code === 0 && errorClass === "none" && !hadErrorEvent,
        exitCode: code,
        sessionId: resolvedSessionId,
        text: textParts.join(""),
        stderr: errBuf,
        events,
        killed,
        killReason,
        errorClass,
        durationMs: Date.now() - startedAt,
      });
    });

    child.on("error", (err) => {
      errBuf += `\n[spawn error] ${err.message}`;
    });

    /** Single settle path — clears all timers, resolves exactly once. */
    function settle(result) {
      if (settled) return;
      settled = true;
      clearInterval(poller);
      clearInterval(hardTimer);
      activeChildren.delete(child);
      resolve(result);
    }
  });
}
