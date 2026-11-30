# Coverage baseline (F-015, 2026-11-30)

Measured baseline for the v8 coverage tooling introduced by F-015
(PROP-3-coverage-tooling, dispositioned 2026-11-30). The threshold in
`vite.config.ts` (`test.coverage.thresholds.lines`) is set to **95** — the
measured overall lines percentage (95.79%) rounded **down** to the nearest
whole percent. It is deliberately set below the measured number, never
aspirational: it catches regressions without churning on normal edits.
Coverage is NOT part of the five dev-team gates (`lint`, `typecheck`,
`test`, `secret-scan`, `smoke`) and not part of E2E; it runs via
`cmd /c pnpm coverage`.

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
