# F-004 build report — M1: signed-in shell + phone-usable chrome + M1 manual testing guide

- Branch: `devteam/F-004` (created from `devteam/main` @ `275a88e`, which
  includes the merged F-003 dependency).
- Commits: `b685ec1` feat(F-004), `aa634c0` test(F-004). Working tree clean.

## What changed and why

F-002 and F-003 had already landed the identity line, sign-out, PM-only
Accounts link, hash routing, and the "Not authorized" screen, so F-004's
implementation is deliberately small — it completes the shell rather than
rebuilding it:

1. **Honest empty state (`src/App.tsx`)** — `SignedInHome` now renders a
   `home-empty-state` paragraph: "No tasks to show yet. Task capture arrives
   in the next milestone (M2); sign-in and accounts are ready to use now."
   No fake data is shown.
2. **Phone-usable chrome (`src/styles.css`)** —
   - `:root { font-size: 16px }` so the base font-size is ≥16px at the root
     (1rem is pinned; body also keeps its 16px).
   - A shared tap-target rule: `button, input, select { min-height: 44px;
     min-width: 44px; font-size: 1rem }` (design doc §5 glove/tap friendly).
   - Styled the primary nav (flat strip, 1px bottom border, underlined
     600-weight links, 44px-tall tap area via padding) and the Accounts
     screen (same utilitarian tokens as login/home: 1px borders, flat
     surfaces, square corners; the accounts table uses `display: block;
     overflow-x: auto` so it swipes sideways at 360px instead of squashing).
   - Contrast: all text is `#1a1a1a` on `#ffffff` (≈16.7:1, well above 4.5:1)
     or white on `#1a1a1a`; no new colours introduced.
   - `viewport`/`theme-color` metas in `index.html` were already present
     from M0 and are untouched.
3. **Vitest/DOM coverage (`src/App.test.tsx`)** — four new tests: identity
   line shows display name + role and the M2 empty state is present;
   sign-out returns to the login screen; signed-out navigation to
   `#/accounts`, `#/tasks`, `#/unknown` all show login; signed-in unknown
   routes fall back to the signed-in home. (Direct `/accounts` as non-PM →
   "Not authorized" was already covered in F-003's tests and still passes.)
4. **`docs/testing/m1.md`** — new step-by-step guide for a non-technical
   human (browser only). Documents the start command
   (`cmd /c pnpm dev` in the worktree folder, then the printed
   `http://localhost:5173/`), the public fixture credentials from
   `src/data/stub.ts` (seed users are dev fixtures, not secrets — the stub
   is the only provider that accepts them), and every spec-listed step:
   open signed-out, wrong-password error, sign in as fixture PM, create a
   staff account, sign out, sign in as the new staff member, PM-only gating
   (no Accounts link for staff; direct `#/accounts` shows "Not authorized";
   signed-out direct navigation shows login), final PM sign-in + sign-out,
   plus an optional 360px phone-width check. Every step states its expected
   result; no step needs repo tooling beyond a browser and starting the dev
   server. Note for testers: routing is hash-based, so direct navigation is
   `#/accounts` in the address bar.
5. **`AGENTS.md` "Current state"** — updated to say the M1 build features are
   implemented and pending PM stage review, pointing to `docs/testing/m1.md`,
   and listing what is still absent (M2 task capture, M4 offline, deploy
   enablement).

## Acceptance criteria

1. **Gates + E2E** — all five gates pass from the worktree root (exact
   counts below); the E2E harness passes with `first-launch` still green
   (scenarios unchanged by me; the tester may extend them separately).
2. **Vitest/DOM signed-in flow** — covered by the four new App tests plus
   the pre-existing F-003 gating tests (details above).
3. **CSS check** — grep over `src/**` for `box-shadow|gradient|border-radius`
   returns **0 matches**; `:root`/16px and `min-height: 44px` rules present
   in `src/styles.css` (8 matching rule lines). ✅
4. **`docs/testing/m1.md`** — exists; covers every listed step with an
   expected result; browser-only. ✅
5. **`AGENTS.md` "Current state"** — mentions M1 build state + guide path. ✅

## Gate outputs (exact)

- `pnpm lint` → exit 0 (eslint clean)
- `pnpm typecheck` → exit 0 (`tsc --noEmit` clean)
- `pnpm test` → **7 test files passed; 105 passed | 4 skipped (109 total)**, exit 0
- `pnpm secret-scan` → `SECRET-SCAN: ok — 56 file(s) scanned, no credential patterns found.`
- `pnpm smoke` → `SMOKE:{"ok":true,"checks":{"build":true,"httpStatus":200,"hasGroundwork":true,"hasMountPoint":true}}`
- E2E harness (`node devteam/e2e --tree <worktree>`) → **PASSED: 6 scenarios
  (accounts-negative 10 checks, accounts-pm-staff 11, first-launch 5,
  login-failure 8, login-persist 8, login-success 8) = 50 checks, 0 failed**.

## Deviations / amendments

None. No approved design decision or process rule was changed; the
AGENTS.md "Current state" edit was explicitly requested by this spec (point 5)
and is not a silent policy amendment. The empty-state wording ("task capture
arrives in M2") tracks the spec's own language and design doc §8.

## Not finished / notes

- Nothing in the spec left unfinished. Two implementation notes for the
  reviewer/tester: (a) the manual guide uses the `dev` server command; the
  gated `preview` flow (`pnpm build && pnpm preview`) serves the same app and
  is what the E2E harness exercises; (b) unknown-route fallback is handled by
  the existing hash router (anything not `#/accounts` → home when signed in,
  login when signed out) — kept minimal per spec, no router library.
- Deploy enablement, offline, task content, manifest/icon changes: out of
  scope per spec, untouched.
