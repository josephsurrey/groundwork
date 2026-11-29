# F-001 — M1 groundwork: app shell hardening + data-layer abstraction + login screen skeleton

- Milestone: M1 (Accounts & setup) — build feature 1 of 5. Kind: build.
- References: design doc `docs/superpowers/specs/2026-11-29-groundwork-design.md` §6 (App technology; Hosting & data), §7.12 (logins), §8 M1 row, §11; M0 plan `docs/superpowers/plans/2026-11-29-m0-devteam-scaffolding.md` Amendment 2026-11-29 (Docker-free local backend) and Task 5 Step 1 (`GROUNDWORK_DATA_URL` hook).
- Depends on: nothing (first M1 feature).

## Design decision this feature records (planner, per M0 plan Amendment 2026-11-29)

The M0 amendment leaves "how much of the local test surface emulates Supabase vs.
abstracts the data layer" to the planner. Decision: **abstract the data layer.**
All app data/auth access goes through one typed seam (`GroundworkData` /
auth methods) with two implementations:

1. **stub** — in-memory/localStorage, deterministic. Default when no Supabase
   env config is present. Used by vitest and the E2E harness (overnight agent
   runs stay free and never touch live data — design doc §6).
2. **supabase** — real client, selected only when `VITE_SUPABASE_URL` +
   `VITE_SUPABASE_ANON_KEY` are present (keys stay outside the repo;
   secret-scan enforces).

The builder must add a dated **2026-11-30** entry to the design doc's
Amendment record stating this decision (docs edit rides the feature branch —
not a silent change).

## Scope

1. `src/data/`: the seam (for M1, only the auth/session methods listed in
   F-002's spec — declare the interface now, populate methods as features
   land; no speculative methods for M2+). Provider selection from env
   (absent → stub). App must boot cleanly when `GROUNDWORK_DATA_URL` is set
   by the E2E harness.
2. Login screen skeleton: rendered inside the root `<main
   data-testid="app-shell">` (that testid and the visible text "Groundwork"
   are contractual — smoke gate and E2E `first-launch` assert them). Contains:
   `data-testid="login-screen"` region, an `h1` "Groundwork", labeled email +
   password inputs, a submit button with accessible name, and an error region.
   Submitting against the stub shows a visible "Sign-in is not available yet"
   message (skeleton — wiring lands in F-002).
3. Shell hardening: base utilitarian styles — plain backgrounds, 1px borders,
   no shadows/gradients/rounded corners; base text ≥16px; interactive targets
   ≥44px tall. No new binary/image assets.

## Acceptance criteria (each independently checkable)

1. All five gates pass from the worktree root: `cmd /c pnpm lint`, `typecheck`,
   `test`, `secret-scan`, `smoke`; smoke prints `SMOKE:{"ok":true,...}`.
2. E2E harness passes with the existing `first-launch` scenario UNCHANGED
   (no edits to `devteam/e2e/` in this feature):
   `node "C:\Users\Joseph\Documents\Projects\Gardening Management\devteam\e2e\run.mjs" --tree "C:\Users\Joseph\Documents\Projects\Gardening Management\devteam\worktree"`.
3. Vitest asserts: (a) provider resolves to stub when Supabase env is absent;
   (b) login screen renders labeled email/password inputs and a named submit
   button; (c) submitting credentials shows the "not available yet" message
   in an element with `role="alert"`; (d) `app-shell` testid present and page
   contains "Groundwork".
4. Grep check over `src/**` (CSS/TSX) finds zero `box-shadow`, `gradient`, or
   `border-radius` declarations; command + result recorded in the build report.
5. Design doc Amendment record contains the dated 2026-11-30 entry; its text
   is quoted in the build report.
6. No image/PDF files read or added; `secret-scan` passes; no env values
   committed.

## Out of scope

Real Supabase adapter and seeded users (F-002); account creation UI (F-003);
auth-guarded signed-in home, role display, manual testing guide (F-004);
routing beyond login/home; offline/service worker (M4); any task features
(M2+); manifest/icon changes; deploy-pipeline changes (wired in M0, remains
disabled until hosting credentials exist — human setup step).
