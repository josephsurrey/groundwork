# 2026-12-11 — F-075 verdict loop: root cause and fix (orchestrator incident)

## What happened

F-075 (M7 settings UI) entered PM review on 2026-12-09. The PM wrote a
`pm-verdict.json` in the **tester's** shape (`{"verdict": "PASS", ...}`, byte-
identical to `test-verdict.json`) with no `decision` field. The orchestrator
requires `{"decision": "APPROVE"|"REJECT"|"ESCALATE", ...}`.

Each pass therefore read `verdict.decision === undefined`, halted as
`verdict-invalid`, parked 10 minutes, and auto-retried. Because a re-run is
skipped only for a valid `APPROVE` (merge retry) or a recorded human approval,
every retry re-fired the **full PM prompt into the same PM session**. That
session grew to **3.3M cumulative input tokens** (1479 output tokens total),
burning ~70k input tokens per cycle while the verdict file never changed:
173 failures over ~2.5 days. F-076..F-079 (the rest of M7) were blocked behind
it; the last merge was F-074.

Evidence: `workspace/review-notes/2026-12-11-verdict-invalid.md` (173 entries),
`workspace/review-notes/2026-12-11-token-heavy.md`,
`state/state.json` (`failStreak["verdict-invalid"] = 173`),
`state/logs/orchestrator.log` around 04:14Z.

## Unstick actions (performed)

- Malformed file preserved as
  `workspace/features/F-075/pm-verdict.invalid-2026-12-11.json`; the readable
  `pm-verdict.json` path is now empty so the review re-runs.
- `F-075.sessions.pmSession` cleared (the 3.3M-token session retired).
- `state.halted` cleared; `failStreak["verdict-invalid"]` reset to 0.
- Status remains `pm`; the next cycle runs a full PM review in a fresh session.

## Orchestrator fix (`devteam/scripts/run.mjs`, config)

1. **Shape validation** — `testVerdictOk()` / `pmVerdictOk()` accept only the
   documented decision values; a shape-invalid file is never treated as a
   REJECT or approved.
2. **Fresh session on malformed verdicts** — PM review retires `pmSession`
   before re-reviewing (the malformed-verdict branch), and the tester path
   retires `testerSession` on a malformed test verdict. No more re-prompting a
   session that has proven it cannot produce the right shape.
3. **Bounded retries** — `invalidVerdictCount` is persisted per feature; after
   `maxInvalidVerdicts` (3, `config.json`) malformed verdicts the feature is
   skipped via the existing `exhaustRework` path (status `rejected`, incident
   note written, pipeline continues) instead of parking forever. The counter
   resets on any valid verdict.

## Not changed

- The 10-minute park ladder and the no-human-stall policy are unchanged;
  transient failures still auto-retry.
- `nudgeVerdict` remains an in-session nudge for a *missing* file (where the
  session does have the review context); it is not used in place of a full
  review after a malformed write.

## Confirmation (2026-12-11 04:28-04:40Z)

After the PM session was retired, the next cycle started a completely new PM
session, which wrote a correctly shaped `APPROVE` (04:33Z). The orchestrator
re-verified the gates, then E2E failed on the F-075 scenarios and routed a
normal builder rework at 04:40Z (builder 05:11-05:24Z, tester running) — the
malformed-verdict loop is closed and F-075 is moving through the pipeline.

## Durable promotion (2026-12-11)

The live orchestrator ran from root `main`, whose harness was 260 commits
behind `devteam/main`; that is why the F-032 within-session input breaker and
the F-057 verdict-loop cap were not protecting the run. The root harness now
carries the `devteam/main` scripts and tests, with the verdict-shape fix and
the F-045 merge-retry guard merged on top; the same fix is ported to
`devteam/main` so future harness work keeps it. Root gates at promotion:
lint, typecheck, test (179 passed), secret-scan (536 files), smoke — all pass.
