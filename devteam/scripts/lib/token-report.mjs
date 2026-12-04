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

  return { window, features, agents, defects: { overLine, nudgeHeavy, thresholdNoBreaker } };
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
  lines.push("");
  return lines;
}
