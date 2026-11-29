# PROP-3 — Add an aggregate `pnpm gates` script with compact one-line-per-gate output

**Problem.** Agents run the five gates as five separate commands, several times per session (builder: "until they pass"; tester: full set + final full-suite). Each run dumps its full tool output (vitest reporter, tsc, vite build log) into session history, which is re-sent on every model call — the dominant token cost. Meanwhile the gates are fast, so nothing prevents many re-runs: measured wall-clock today (2026-11-30, worktree root): lint 1.6s, typecheck 2.2s, test 4.0s, secret-scan 0.5s, smoke 3.3s — 11.6s total.

**Evidence.**
- Gate timings measured 2026-11-30 via `Measure-Command` per gate (all exit 0): values above; `pnpm test` reports 91 passed | 4 skipped (95 total) in 2.81s; smoke builds in 771ms and serves HTTP 200.
- The five separate invocations per pass mean ≥5 large tool results per pass; with builder+tester sessions averaging 2.08M / 2.44M input tokens per turn (25,894,594 input tokens over 15 team turns, ≈181:1 input:output), shrinking the per-run output is the cheapest available reduction.
- No aggregate script exists today: `package.json` gates are invoked individually by prompts (`prompts.mjs` L73, L112) and there is no `pnpm gates` script.

**Proposed change.** Add `scripts/gate-all.mjs` wired as `pnpm gates`: runs lint → typecheck → test → secret-scan → smoke in sequence; on PASS prints exactly one line per gate (`PASS lint 1.6s`), plus the vitest totals line and the `SMOKE:{...}` JSON; on FAIL prints the failing gate's last ~30 lines and stops. Update `builderPrompt`/`testerPrompt`: "run `cmd /c pnpm gates`; for a failing gate, re-run that gate alone for full output." This collapses 5 tool calls and their full outputs into 1 call with ~10 lines, per pass.

**Risk.** Low. Additive — existing gate definitions in `package.json` and `devteam/scripts/lib/gates.mjs` are untouched, so the orchestrator's own gate checks keep working. Failure detail requires one extra targeted re-run, which the prompt change makes explicit.

**Estimated size.** S (one ~60-line script + two prompt lines).
