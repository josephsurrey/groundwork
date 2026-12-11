/**
 * F-051 (PROP-29): token cost accounting rollup over the orchestrator's
 * tokenLog (state.json -> s.tokenLog, capped at the last 50 entries by
 * recordTurnTokens in run.mjs). PROP-29's problem: per-feature / per-phase
 * cost defects (e.g. 17 of 50 turns over the 2M line) were found only by
 * manual parsing of the raw log, a day late. This module turns the window
 * into the one table the planner reads at queue time (rendered into
 * MORNING-REVIEW.md by run.mjs's writeMorningReview wiring).
 *
 * PURE on purpose: no fs, no config, no state imports -- the caller passes
 * the tokenLog entries, the breaker thresholds, and any recorded breaker
 * firings in (the run.mjs wiring reads state.json and the review-notes dir;
 * devteam/scripts/token-report.test.mjs passes the committed fixture).
 * Read-only aggregation: nothing here writes anywhere.
 *
 * Inputs are tokenLog-shaped records as recorded by recordTurnTokens:
 *   { at: ISO string, agent: string, feature: id, phase: string,
 *     input: number, output: number, reasoning?: number }
 * `agent` is the agent NAME as recorded (recordTurnTokens stores `agentId`
 * = config.agents[role] ?? role -- e.g. "gv-builder", the tester's live
 * state.json shows exactly these), NOT the role id. Thresholds
 * (config.sessionInputBreaker) and breaker-note firings are keyed by ROLE
 * ("builder"/"tester"/"pm"), so callers pass `agentToRole` (name -> role,
 * derived from config.agents) to bridge the two namespaces; without it the
 * lookup is identity and name-keyed turns are never threshold-flagged (the
 * F-051 verification caught exactly that dead-detector failure mode).
 * Entries missing a numeric `input` or a string `at` are skipped (malformed
 * rather than mis-summed) -- non-finite inputs (NaN/Infinity, e.g. from a
 * corrupt usage reading) are malformed too and are skipped the same way;
 * a single one would otherwise poison the window sums.
 * F-070 (PROP-55 + PROP-50 + PROP-53 accounting half): entries may also carry
 * `turnKind` ("normal" | "retry" | "nudge" | "breaker-continuation") and
 * `durationMs` (the recorded attempt's wall-clock ms), stamped by turn()/
 * recordTurnTokens after F-070 ships. Legacy entries without them roll up as
 * normal/unknown without error (the F-055 convention): the replay-tax line
 * renders "unavailable" rather than an understated share, while the
 * nudge-premium and cycle-accounting lines keep working from the phase
 * suffix (the `-nudge` identification predates the stamp).
 */
export const DEFAULT_DEFECT_INPUT_LINE = 2_000_000;

/**
 * F-032's validated within-session input-breaker thresholds (config.json's
 * sessionInputBreaker: builder 3.0M / tester 3.0M / pm 1.0M). The run.mjs
 * wiring passes config.sessionInputBreaker when present, so these defaults
 * only cover a config without the key. Roles without a key (planner,
 * optimizer) are never threshold-flagged, matching F-032's "roles without a
 * key never trip".
 */
export const DEFAULT_BREAKER_THRESHOLDS = { builder: 3_000_000, tester: 3_000_000, pm: 1_000_000 };

/**
 * A breaker firing lands MID-turn (inputBreakerContinuation runs inside the
 * turn's model-call loop) while a tokenLog entry's `at` is the turn's END, so
 * a firing that covers a turn sits at or before the entry's `at` and within
 * this window of it (turnTimeoutMs is 2h; 6h leaves slack for a hung turn's
 * retries without matching an unrelated older turn).
 */
export const DEFAULT_BREAKER_MATCH_WINDOW_MS = 6 * 60 * 60 * 1000;

const NUDGE_SUFFIX = "-nudge";

/** F-070: the cycle trio renders first, in cycle order; everything else after. */
const CYCLE_PHASE_ORDER = ["build", "test", "pm"];

function cyclePhaseOrder(phase) {
  const i = CYCLE_PHASE_ORDER.indexOf(phase);
  return i === -1 ? CYCLE_PHASE_ORDER.length : i;
}

function dayKey(at) {
  return at.slice(0, 10);
}

function byString(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A turn has a recorded breaker firing when one matches the turn's ROLE
 * (firings are recorded by role id) + phase, at or before the turn's end and
 * within the match window. */
function hasRecordedFiring(entry, firings, windowMs, role) {
  const end = Date.parse(entry.at);
  return firings.some((f) => {
    if (!f || f.agent !== role || f.phase !== entry.phase) return false;
    const t = Date.parse(f.at);
    if (!Number.isFinite(t) || !Number.isFinite(end)) return false;
    return t <= end && end - t <= windowMs;
  });
}

/**
 * The rollup. Options:
 *   defectInputLine     - the standing defect line (default 2M, PROP-29; NOT
 *                         config.tokenHeavyTurnInput 2.5M, which is the
 *                         post-hoc incident-NOTE threshold, F-032)
 *   thresholds          - role -> input-breaker threshold (F-032 semantics:
 *                         a turn is flagged only when input > threshold)
 *   breakerFirings      - [{ at, agent, phase }] parsed from the recorded
 *                         input-breaker review notes (parseBreakerFirings);
 *                         `agent` is the ROLE id the note was written with
 *   agentToRole         - agent NAME -> role id (e.g. { "gv-builder":
 *                         "builder" }, derived from config.agents) bridging
 *                         the tokenLog's agent namespace to the thresholds'
 *                         and firings' role namespace; omitted -> identity
 *   breakerMatchWindowMs- how far back a firing may sit from the turn's end
 */
export function buildTokenReport(entries, options = {}) {
  const defectLine = options.defectInputLine ?? DEFAULT_DEFECT_INPUT_LINE;
  const thresholds = options.thresholds ?? DEFAULT_BREAKER_THRESHOLDS;
  const firings = Array.isArray(options.breakerFirings) ? options.breakerFirings : [];
  const windowMs = options.breakerMatchWindowMs ?? DEFAULT_BREAKER_MATCH_WINDOW_MS;
  const agentToRole = options.agentToRole ?? {};
  const roleOf = (a) => agentToRole[a] ?? a;

  const list = (Array.isArray(entries) ? entries : []).filter(
    (e) =>
      e &&
      typeof e.at === "string" &&
      typeof e.input === "number" &&
      Number.isFinite(e.input),
  );

  // Window total (input, output, turns) so successive days are comparable.
  const window = { turns: list.length, input: 0, output: 0, from: null, to: null };
  for (const e of list) {
    window.input += e.input;
    window.output += typeof e.output === "number" ? e.output : 0;
    if (window.from === null || e.at < window.from) window.from = e.at;
    if (window.to === null || e.at > window.to) window.to = e.at;
  }

  // Per-feature totals: input sum, turn count, distinct phases, day split.
  const featureMap = new Map();
  for (const e of list) {
    const key = typeof e.feature === "string" && e.feature ? e.feature : "(unknown)";
    const f = featureMap.get(key) ?? { feature: key, input: 0, turns: 0, phases: new Set(), byDay: new Map() };
    const day = dayKey(e.at);
    f.input += e.input;
    f.turns += 1;
    f.phases.add(typeof e.phase === "string" && e.phase ? e.phase : "(unknown)");
    if (day) f.byDay.set(day, (f.byDay.get(day) ?? 0) + e.input);
    featureMap.set(key, f);
  }
  const features = [...featureMap.values()].map((f) => {
    const days = [...f.byDay.entries()].sort(([a], [b]) => byString(a, b));
    const latest = days[days.length - 1];
    const prior = days.length > 1 ? days[days.length - 2] : null;
    return {
      feature: f.feature,
      input: f.input,
      turns: f.turns,
      phases: [...f.phases].sort(byString),
      // The day's delta only where a prior day's data is present in the
      // window (<=50 entries usually span one or two days).
      delta: prior
        ? {
            latestDay: latest[0],
            latestInput: latest[1],
            priorDay: prior[0],
            priorInput: prior[1],
            input: latest[1] - prior[1],
          }
        : null,
    };
  });
  features.sort((a, b) => b.input - a.input || byString(a.feature, b.feature));

  // Per-agent per-phase averages over the phase kinds seen in the window
  // (build / test / pm / pm-nudge / optimize in the observed data).
  const agentMap = new Map();
  for (const e of list) {
    const agent = typeof e.agent === "string" && e.agent ? e.agent : "(unknown)";
    const phase = typeof e.phase === "string" && e.phase ? e.phase : "(unknown)";
    const key = `${agent}|${phase}`;
    const a = agentMap.get(key) ?? { agent, phase, input: 0, turns: 0 };
    a.input += e.input;
    a.turns += 1;
    agentMap.set(key, a);
  }
  const agents = [...agentMap.values()]
    .map((a) => ({ agent: a.agent, phase: a.phase, turns: a.turns, avgInput: Math.round(a.input / a.turns) }))
    .sort((a, b) => byString(a.agent, b.agent) || byString(a.phase, b.phase));

  // Defect list, three kinds:
  //   overLine            - every turn over the standing 2M input line
  //   nudgeHeavy          - a nudge turn whose input >= its phase turn's
  //                         input (the phase turn is the closest earlier
  //                         same-agent/same-feature turn of the base phase)
  //   thresholdNoBreaker  - a turn over its role's F-032 input-breaker
  //                         threshold with NO recorded breaker firing (the
  //                         PROP-24 staleness symptom detector: a stale
  //                         executing copy never fires the breaker)
  const overLine = [];
  const nudgeHeavy = [];
  const thresholdNoBreaker = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const feature = typeof e.feature === "string" && e.feature ? e.feature : "(unknown)";
    const phase = typeof e.phase === "string" && e.phase ? e.phase : "(unknown)";
    const agent = typeof e.agent === "string" && e.agent ? e.agent : "(unknown)";
    const record = { at: e.at, agent, feature, phase, input: e.input };
    if (e.input > defectLine) overLine.push(record);
    const limit = thresholds?.[roleOf(agent)];
    if (typeof limit === "number" && e.input > limit && !hasRecordedFiring(e, firings, windowMs, roleOf(agent))) {
      thresholdNoBreaker.push({ ...record, threshold: limit });
    }
    if (phase.endsWith(NUDGE_SUFFIX)) {
      const basePhase = phase.slice(0, phase.length - NUDGE_SUFFIX.length);
      let phaseTurn = null;
      for (let j = i - 1; j >= 0 && !phaseTurn; j--) {
        const p = list[j];
        if (p.agent === agent && p.phase === basePhase && p.feature === feature) phaseTurn = p;
      }
      if (phaseTurn && e.input >= phaseTurn.input) {
        nudgeHeavy.push({
          ...record,
          basePhase,
          phaseTurnAt: phaseTurn.at,
          phaseTurnInput: phaseTurn.input,
        });
      }
    }
  }

  // F-070 (PROP-55): the replay-tax rollup — the input and share spent in
  // non-normal turns (retry / nudge / breaker-continuation, the replay shapes
  // PROP-55 names). turnKind exists only on entries recorded after F-070
  // ships, so the numbers are built for rendering only when EVERY entry in
  // the window carries the stamp: a mixed window would understate the share
  // (legacy turns include unmarked nudges/retries), and "unavailable" beats a
  // wrong number (the F-055 convention). An unrecognized turnKind string is
  // still non-normal — it buckets under itself rather than vanishing.
  const unstamped = list.filter((e) => typeof e.turnKind !== "string").length;
  const kindTotals = new Map();
  let replayInput = 0;
  let replayTurns = 0;
  for (const e of list) {
    if (typeof e.turnKind !== "string" || e.turnKind === "normal") continue;
    const k = kindTotals.get(e.turnKind) ?? { kind: e.turnKind, input: 0, turns: 0 };
    k.input += e.input;
    k.turns += 1;
    kindTotals.set(e.turnKind, k);
    replayInput += e.input;
    replayTurns += 1;
  }
  const replayTax = {
    present: list.length > 0 && unstamped === 0,
    input: replayInput,
    turns: replayTurns,
    kinds: [...kindTotals.values()].sort((a, b) => b.input - a.input || byString(a.kind, b.kind)),
    unstamped,
    sharePct: window.input > 0 ? Math.round((replayInput / window.input) * 1000) / 10 : 0,
  };

  // F-070 (PROP-50): the nudge-premium line — every nudge turn whose input is
  // >= its parent turn's (parent = the turn that triggered the verdict: the
  // closest earlier same-agent/same-feature turn of the base phase), with the
  // ratio. Nudge turns are identified by the `-nudge` phase suffix — the same
  // identification the nudgeHeavy defect and consecutiveVerdictTurns use, so
  // legacy windows stay covered without the F-070 stamp. The flagged turns
  // ARE the nudgeHeavy defect list plus the ratio: one detection, two named
  // consumers (the F-051 defect records stay byte-compatible for its pins).
  const nudgeTurns = list.filter((e) => typeof e.phase === "string" && e.phase.endsWith(NUDGE_SUFFIX)).length;
  const nudgePremium = {
    nudgeTurns,
    flagged: nudgeHeavy.map((t) => ({ ...t, ratio: t.phaseTurnInput > 0 ? t.input / t.phaseTurnInput : null })),
  };

  // F-070 (PROP-53 accounting half): per-feature cycle accounting — input per
  // phase with each nudge folded into its base phase ("pm-nudge" -> "pm"),
  // plus the feature total, the denominator a future park-at-cycle policy
  // decides from. Attribution is by the entry's own feature field (the
  // orchestrator records a nudge under the same feature as the turn that
  // triggered it), so every turn counts for exactly one feature and once in
  // its total — interleaved features never cross-contaminate.
  const cycleMap = new Map();
  for (const e of list) {
    const key = typeof e.feature === "string" && e.feature ? e.feature : "(unknown)";
    const phase = typeof e.phase === "string" && e.phase ? e.phase : "(unknown)";
    const base = phase.endsWith(NUDGE_SUFFIX) ? phase.slice(0, phase.length - NUDGE_SUFFIX.length) : phase;
    const c = cycleMap.get(key) ?? { feature: key, total: 0, phases: new Map() };
    c.total += e.input;
    c.phases.set(base, (c.phases.get(base) ?? 0) + e.input);
    cycleMap.set(key, c);
  }
  const cycleAccounting = [...cycleMap.values()]
    .map((c) => ({
      feature: c.feature,
      total: c.total,
      phases: [...c.phases.entries()]
        .map(([phase, input]) => ({ phase, input }))
        .sort((a, b) => cyclePhaseOrder(a.phase) - cyclePhaseOrder(b.phase) || byString(a.phase, b.phase)),
    }))
    .sort((a, b) => b.total - a.total || byString(a.feature, b.feature));

  const perRequestAgents = new Map();
  for (const e of list) {
    const rc = e.requestCount;
    if (typeof rc !== "number" || !Number.isFinite(rc) || rc < 1) continue; // legacy / empty
    const agent = typeof e.agent === "string" && e.agent ? e.agent : "(unknown)";
    const a = perRequestAgents.get(agent) ?? { agent, requests: 0, turns: 0, avgSamples: [], max: 0, overLine: [] };
    a.requests += rc;
    a.turns += 1;
    a.avgSamples.push(e.input / rc);
    if (typeof e.maxRequestInput === "number" && Number.isFinite(e.maxRequestInput) && e.maxRequestInput > a.max) {
      a.max = e.maxRequestInput;
    }
    if (e.input > defectLine) a.overLine.push({ input: e.input, requests: rc });
    perRequestAgents.set(agent, a);
  }
  const perRequest = {
    present: perRequestAgents.size > 0,
    agents: [...perRequestAgents.values()]
      .map((a) => {
        const sorted = [...a.avgSamples].sort((x, y) => x - y);
        return {
          agent: a.agent,
          requests: a.requests,
          turns: a.turns,
          p50: Math.round(percentile(sorted, 50)),
          p95: Math.round(percentile(sorted, 95)),
          max: Math.round(a.max),
          overLine: a.overLine,
        };
      })
      .sort((a, b) => byString(a.agent, b.agent)),
  };
  const cached = cachedInputSummary(list, window);

  return { window, features, agents, perRequest, cached, replayTax, nudgePremium, cycleAccounting, defects: { overLine, nudgeHeavy, thresholdNoBreaker } };
}

/**
 * Parse the recorded input-breaker firings out of the review-notes files
 * (the caller reads devteam/workspace/review-notes/*-input-breaker.md and
 * passes the contents). Each firing entry's heading is
 *   ## <stamp> -- <agent>/<phase> session retired by the input breaker ...
 * (writeReviewNote's `## ${stamp} — ${title}` with inputBreakerContinuation's
 * title); the separator dash is not matched (the phrase search is unanchored),
 * so the parser survives the note file's formatting. Pure text in, records
 * out -- nothing here reads or writes files.
 */
export function parseBreakerFirings(noteTexts) {
  const firings = [];
  for (const text of Array.isArray(noteTexts) ? noteTexts : []) {
    if (typeof text !== "string") continue;
    for (const line of text.split(/\r?\n/)) {
      const heading = line.match(/^##\s+(\S+)\s+(.+)$/);
      if (!heading) continue;
      const title = heading[2].match(/([a-z-]+)\/([a-z-]+) session retired by the input breaker\b/);
      if (title) firings.push({ at: heading[1], agent: title[1], phase: title[2] });
    }
  }
  return firings;
}

/**
 * F-055 (PROP-31): per-request observability over the window. tokenLog gains
 * requestCount/maxRequestInput/cachedInput only on entries recorded after
 * F-055 ships, so entries without them (legacy) are skipped here — never
 * broken (deliverable 4). Each assistant message is one model request, but
 * tokenLog stores per-TURN (session-cumulative) aggregates, so the
 * per-request samples per turn are:
 *   avg = input/requestCount  (the per-request context payment the
 *                               "within-session re-payment" hypothesis is
 *                               about; the ratio stays exact because both
 *                               fields are session-cumulative)
 *   max = maxRequestInput     (the turn's fattest single request — the
 *                               "fat tool results" hypothesis)
 * p50/p95 (nearest-rank) go over the avg samples per agent; `max` pins the
 * largest single request. `overLine` carries the request counts for the
 * >2M-line turns (the standing defect line), so the planner can separate
 * "long session" (many requests, similar per-request input) from "fat tool
 * results" (few requests, max ≈ input).
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * F-055 (PROP-37): window-wide cachedInput presence. `populated` is the
 * definitive answer to PROP-37's question for this window (was the provider's
 * cached-tokens field ever populated through the dahl router?); the hit rate
 * is the cached sum over the window's whole input (legacy turns contribute
 * input but no cache data, so a mixed window's rate understates the
 * populated turns' rate — stated as a window rate on purpose).
 */
function cachedInputSummary(list, window) {
  let total = 0;
  let turns = 0;
  for (const e of list) {
    if (typeof e.cachedInput === "number" && Number.isFinite(e.cachedInput)) {
      total += e.cachedInput;
      turns += 1;
    }
  }
  return {
    populated: total > 0,
    total: Math.round(total),
    turns,
    hitRatePct: window.input > 0 ? Math.round((total / window.input) * 1000) / 10 : 0,
  };
}

function m(n) {
  return `${(n / 1e6).toFixed(2)}M`;
}

function signed(n) {
  return `${n < 0 ? "-" : "+"}${m(Math.abs(n))}`;
}

function shortAt(at) {
  return typeof at === "string" ? at.replace(/\.\d{3}Z$/, "Z") : String(at);
}

/**
 * Render the rollup as the MORNING-REVIEW section lines (writeMorningReview
 * pushes them straight into the report). Pure: report in, lines out.
 */
export function renderTokenReportSection(report) {
  const w = report?.window ?? { turns: 0, input: 0, output: 0, from: null, to: null };
  const features = report?.features ?? [];
  const agents = report?.agents ?? [];
  const d = report?.defects ?? { overLine: [], nudgeHeavy: [], thresholdNoBreaker: [] };
  const lines = [];
  lines.push("");
  lines.push("## Token cost rollup (PROP-29, F-051)");
  lines.push("");
  lines.push(
    `- Window: the orchestrator's state.json tokenLog, capped at its LAST 50 ENTRIES -- ` +
      `${w.turns} turn(s), input ${m(w.input)} / output ${m(w.output)}` +
      (w.from && w.to ? `, ${shortAt(w.from)} to ${shortAt(w.to)}` : ``) +
      `. This section covers at most the last 50 turns, never all-time.`,
  );
  lines.push("");
  lines.push(
    "Per-feature totals (input, descending; day delta = the latest day's input minus the most recent earlier day with data in the window):",
  );
  lines.push("");
  lines.push("| feature | input | turns | phases | day delta |");
  lines.push("| --- | --- | --- | --- | --- |");
  if (features.length === 0) lines.push("| (no turns in window) | - | - | - | - |");
  for (const f of features) {
    const delta = f.delta ? signed(f.delta.input) : "(no prior day in window)";
    lines.push(`| ${f.feature} | ${m(f.input)} | ${f.turns} | ${f.phases.join(", ")} | ${delta} |`);
  }
  lines.push("");
  lines.push("Per-agent per-phase average input:");
  lines.push("");
  lines.push("| agent | phase | turns | avg input |");
  lines.push("| --- | --- | --- | --- |");
  if (agents.length === 0) lines.push("| (no turns in window) | - | - | - |");
  for (const a of agents) {
    lines.push(`| ${a.agent} | ${a.phase} | ${a.turns} | ${m(a.avgInput)} |`);
  }
  lines.push("");
  // F-055 (PROP-31 + PROP-37): one per-agent line with p50/p95 per-request
  // input + the request counts of the >2M-line turns, and one cachedInput
  // line (hit rate when populated, definitive negative when always 0/absent).
  // Legacy windows (no recorded requestCount) render the explicit no-data
  // line rather than vanishing silently.
  lines.push(
    "Per-request input (PROP-31, F-055; per-turn samples: avg request input = input/requestCount, " +
      "max = the turn's fattest single request; recorded only where requestCount exists):",
  );
  lines.push("");
  const pr = report?.perRequest ?? { present: false, agents: [] };
  if (pr.agents.length === 0) {
    lines.push("- (no requestCount data in this window — legacy tokenLog entries)");
  } else {
    for (const a of pr.agents) {
      const over = a.overLine.length
        ? `; >${m(DEFAULT_DEFECT_INPUT_LINE)} turns: ` + a.overLine.map((t) => `${m(t.input)}/${t.requests} req`).join(", ")
        : "";
      lines.push(
        `- ${a.agent}: per-request input p50 ${m(a.p50)} / p95 ${m(a.p95)} (max ${m(a.max)}), ` +
          `${a.requests} request(s) in ${a.turns} turn(s)` +
          over,
      );
    }
  }
  const cached = report?.cached ?? { populated: false, total: 0, turns: 0, hitRatePct: 0 };
  lines.push(
    `- cachedInput (PROP-37): ` +
      (cached.populated
        ? `${m(cached.total)} cached-input token(s) on ${cached.turns} turn(s) with the field — hit rate ${cached.hitRatePct}% of window input`
        : `never populated (0/absent on all ${w.turns} turn(s)) — dahl cache-visibility question: definitive negative for this window`),
  );
  lines.push("");
  lines.push(
    `Defects (the planner reads this at queue time; nothing acts on it automatically): ` +
      `standing line input > ${m(DEFAULT_DEFECT_INPUT_LINE)}; a nudge turn whose input >= its phase turn's; ` +
      `a turn over its role's F-032 input-breaker threshold with no recorded breaker firing.`,
  );
  lines.push(`- input > ${m(DEFAULT_DEFECT_INPUT_LINE)}: ${d.overLine.length} turn(s)`);
  for (const t of d.overLine) {
    lines.push(`  - ${shortAt(t.at)} ${t.agent}/${t.feature} ${t.phase} ${m(t.input)}`);
  }
  lines.push(`- nudge turn >= its phase turn: ${d.nudgeHeavy.length} turn(s)`);
  for (const t of d.nudgeHeavy) {
    lines.push(
      `  - ${shortAt(t.at)} ${t.agent}/${t.feature} ${t.phase} ${m(t.input)} ` +
        `(>= its ${t.basePhase} turn ${m(t.phaseTurnInput)} at ${shortAt(t.phaseTurnAt)})`,
    );
  }
  lines.push(`- threshold-crossing without a recorded breaker firing: ${d.thresholdNoBreaker.length} turn(s)`);
  for (const t of d.thresholdNoBreaker) {
    lines.push(`  - ${shortAt(t.at)} ${t.agent}/${t.feature} ${t.phase} ${m(t.input)} (${t.agent} threshold ${m(t.threshold)})`);
  }
  // F-070 (PROP-55 + PROP-50 + PROP-53 accounting half): the replay-tax,
  // nudge-premium, and cycle-accounting lines. The replay tax renders numbers
  // only when every window entry carries the F-070 turnKind stamp — a mixed
  // window renders "unavailable" rather than an understated share (legacy
  // turns include unmarked nudges/retries); the premium and cycle lines keep
  // working on legacy windows via the -nudge phase suffix.
  const rt = report?.replayTax ?? { present: false, unstamped: w.turns, kinds: [], sharePct: 0, input: 0, turns: 0 };
  if (w.turns === 0) {
    lines.push("- Replay tax (PROP-55, F-070): no turns in this window");
  } else if (rt.present) {
    const kinds = rt.kinds.length ? rt.kinds.map((k) => `${k.kind} ${m(k.input)} (${k.turns} turn(s))`).join(", ") : "none";
    lines.push(
      `- Replay tax (PROP-55, F-070): ${rt.sharePct}% of window input (${m(rt.input)} of ${m(w.input)}) went to ` +
        `non-normal turn(s) — ${kinds} — ${rt.turns} of ${w.turns} turn(s)`,
    );
  } else {
    lines.push(
      `- Replay tax (PROP-55, F-070): unavailable — ${rt.unstamped} of ${w.turns} turn(s) in this window lack the ` +
        `F-070 turnKind stamp (legacy entries; a share would understate the tax)`,
    );
  }
  const np = report?.nudgePremium ?? { nudgeTurns: 0, flagged: [] };
  if (np.nudgeTurns === 0) {
    lines.push("- Nudge premium (PROP-50, F-070): no nudge turns in this window");
  } else if (np.flagged.length === 0) {
    lines.push(`- Nudge premium (PROP-50, F-070): none — all ${np.nudgeTurns} nudge turn(s) cost < their parent turn's input`);
  } else {
    lines.push(`- Nudge premium (PROP-50, F-070): ${np.flagged.length} of ${np.nudgeTurns} nudge turn(s) cost >= their parent turn's input:`);
    for (const t of np.flagged) {
      const ratio = t.ratio === null ? "(parent input 0)" : `${t.ratio.toFixed(2)}x`;
      lines.push(
        `  - ${shortAt(t.at)} ${t.agent}/${t.feature} ${t.phase} ${m(t.input)} vs parent ${t.basePhase} ` +
          `${m(t.phaseTurnInput)} at ${shortAt(t.phaseTurnAt)} — ${ratio}`,
      );
    }
  }
  lines.push("");
  lines.push(
    "Cycle accounting (PROP-53 accounting half, F-070; per feature: input per phase with each nudge folded into its base phase; " +
      "the total is the denominator a future park-at-cycle policy decides from):",
  );
  lines.push("");
  const cycles = report?.cycleAccounting ?? [];
  if (cycles.length === 0) lines.push("- (no turns in window)");
  for (const c of cycles) {
    lines.push(`- ${c.feature}: total ${m(c.total)} — ${c.phases.map((p) => `${p.phase} ${m(p.input)}`).join(", ")}`);
  }
  lines.push("");
  return lines;
}
