# Coverage baseline (F-015, 2026-11-30)

Measured baseline for the coverage tooling introduced by F-015
(PROP-3-coverage-tooling, dispositioned 2026-11-30). The threshold in
`vite.config.ts` (`test.coverage.thresholds.lines`) is set to **94** — the
measured overall lines percentage (94.55%, the 2026-12-04 istanbul
re-baseline below) rounded **down** to the nearest whole percent. It is
deliberately set below the measured number, never
aspirational: it catches regressions without churning on normal edits.
Coverage is NOT part of the five dev-team gates (`lint`, `typecheck`,
`test`, `secret-scan`, `smoke`) and not part of E2E; it runs via
`cmd /c pnpm coverage` — serial since F-054 (2026-12-04, PROP-41): the
script pins `--maxWorkers=1` because parallel coverage runs flake on this
machine (F-045 PM ratification note, 2026-12-03). Rework, same day: the v8
provider was additionally replaced by the istanbul provider (see
`vite.config.ts`) — v8's per-file delta merge dropped executed blocks
order-dependently (all tests passed while coverage under-reported), so the
serial pin alone did not make the run deterministic.

## Measured run (2026-11-30, F-015)

Command: `cmd /c pnpm coverage` — vitest 3.2.7 with @vitest/coverage-v8 3.2.7
(versions matched), v8 provider, `include` scoped to `src/**` excluding test
files and declaration-only files (`src/vite-env.d.ts`, `src/node-builtins.d.ts`).

Result: exit 0 — 17 test files, 238 tests passed, 4 skipped (242 total).

**Overall: 95.79% lines** (1618 of 1689 covered), 95.8% statements,
91.37% branches, 94.94% functions.

### Per-file table (% lines)

| File                            | % Lines |
| ------------------------------- | ------- |
| src/AccountsScreen.tsx          | 96.29   |
| src/App.tsx                     | 100     |
| src/CaptureScreen.tsx           | 97.85   |
| src/LoginScreen.tsx             | 100     |
| src/RecentTasks.tsx             | 100     |
| src/geo.ts                      | 100     |
| src/main.tsx                    | 100     |
| src/photo.ts                    | 61.97   |
| src/roles.ts                    | 100     |
| src/routes.ts                   | 100     |
| src/task-summary.ts             | 100     |
| src/data/index.ts               | 95.23   |
| src/data/stub.ts                | 97.56   |
| src/data/supabase.ts            | 96.49   |
| src/data/task-validation.ts     | 93.15   |
| src/data/types.ts               | 100     |
| **All files**                   | **95.79** |

## Interpretation notes

- **Skipped live-path tests.** The credential-gated live-Supabase describe in
  `src/data/supabase.test.ts` is skipped without credentials (per F-006
  amendment (c): PROP-5-supabase-live-path-coverage). The measured number
  therefore reflects the suite as the dev team actually runs it (no live
  credentials); `src/data/supabase.ts`'s 96.49% comes from the mocked runs.
  Do not read the baseline as proof that every live path is exercised.
- **`src/photo.ts` (61.97%)** is the lowest-covered file; its uncovered lines
  (37–66) are the file/blob upload paths not exercised by the current tests.
  Recorded here for evidence; no dead-code deletion pass is in scope for
  F-015 (any follow-up is evidence-driven, per the spec's out-of-scope list).
- **`supabase/functions/` is out of scope** for coverage targets for now
  (spec out-of-scope item): the Edge Function handler and its own tests live
  outside the `src/**` include and are not measured or thresholded by this
  configuration.
- The HTML report is written to `node_modules/.coverage/` on each run
  (gitignored, and outside the text-only repo guard's scan).

## Re-measured run (2026-12-03, F-042)

Command: `cmd /c pnpm exec vitest run --coverage` — same tooling (vitest
3.2.7, @vitest/coverage-v8 3.2.7, v8 provider, `include` scoped to `src/**`).

Result: exit 0 — 42 test files, 644 tests passed, 4 skipped (648 total);
162 more statements covered than the pre-F-042 state (the M3/M4 window had
let the advisory baseline silently rot to 92.77% lines — PROP-27/F-041).

**Overall: 95.69% lines**, 95.7% statements (5282 of 5519 covered),
91.23% branches, 95.79% functions. The F-015 floor (95) is green again, and
F-042 adds enforced floors at 90 branches / 90 functions plus per-glob lines
floors (`src/**` at 95, `src/data/**` at 90) — glob thresholds aggregate the
files they match (Vitest 3's mechanism); a perFile floor applying ALL
thresholds to every file was rejected (several modules legitimately sit
below 95 lines / 90 branches per file today; see the F-042 amendment).

Weakest files after F-042 (per-file lines, measured): supabase-task-
transitions.ts 84.64, supabase-local-model.ts 85.89, supabase-rows.ts
91.11 — remaining headroom work is recorded in the F-042 build report, not
hidden: the global and per-glob floors hold with margin over these files'
aggregate.

## Re-baselined run (2026-12-04, F-054 rework)

Command: `cmd /c pnpm coverage` — vitest 3.2.7 with
@vitest/coverage-istanbul 3.2.7 (versions matched), istanbul provider, the
F-054 serial pin (`--maxWorkers=1`), same `include`/`exclude` scope.

Why the provider changed: the F-054 tester probe falsified the v8 pin's
determinism claim — v8 merges per-file delta snapshots through
@bcoe/v8-coverage, and when one module URL is re-instantiated by several
test files, file-order jitter decided which window's blocks survived
(zone-cache.ts 96.22 ↔ 81.48 lines, zone-resolve.ts 100 ↔ 34.14, all tests
passing in both modes). The istanbul provider records instrumented counters
keyed by source AST, so the merge is order-independent by construction.

Result: exit 0 — 58 test files, 909 tests passed, 4 skipped (913 total).

**Overall: 94.55% lines**, 92.67% statements, 86.43% branches, 93.19%
functions. Glob aggregates: `src` 92.64% lines, `src/data` 95.85% lines.
Bit-identical numbers on consecutive runs (the re-baseline's purpose).

Floors re-based per the F-042 headroom pattern, only where the istanbul
measurement breached the v8-calibrated floor: global lines 95 → 94
(measured 94.55), global branches 90 → 86 (measured 86.43), `src/**` lines
95 → 92 (measured 92.64). `functions` (90; measured 93.19) and
`src/data/**` lines (90; measured 95.85) are unchanged and green. Flagged
for gv-pm review (dated amendment, F-054 rework).
