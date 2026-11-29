# F-004 — M1: signed-in shell + phone-usable chrome + M1 manual testing guide

- Milestone: M1 (Accounts & setup) — build feature 4 of 5 (last build
  feature). Kind: build.
- References: design doc §8 M1 row ("empty shell app on HTTPS with
  phone-usable chrome"), §5 (devices: large text, high contrast, glove/tap
  friendly), §11 (utilitarian visual language), working agreement in
  `AGENTS.md` (every milestone ships `docs/testing/<milestone>.md`).
- Depends on: F-003 merged.

## Scope

1. Signed-in home: identity line "Signed in as <display name> (<role>)",
   sign-out control, PM-only "Accounts" link; an honest empty-state line
   noting task capture arrives in M2 (no fake data).
2. Auth guard: signed-out users always see the login screen; after sign-in,
   home. Unknown routes fall back to home (signed-in) or login (signed-out).
   No router library required — keep it minimal.
3. Phone-usable chrome: base font-size ≥16px on `html`/`:root`; buttons and
   inputs min-height 44px (CSS); body text contrast ≥4.5:1 against background;
   usable at 360px viewport width; utilitarian tokens only. `viewport` meta
   and `theme-color` already exist from M0 — keep them.
4. `docs/testing/m1.md`: step-by-step guide a non-technical human can follow
   (browser only, no repo tools): open the app (documented preview/start
   command), sign in as fixture PM, wrong-password error check, create a
   staff account, sign in as that staff member, PM-only gating check
   (staff member sees no Accounts link; direct `/accounts` shows Not
   authorized), sign-out. Every step states its expected result.
5. `AGENTS.md` "Current state": update to reflect that M1 accounts & setup
   features are built and pending PM stage review, pointing to
   `docs/testing/m1.md`. (The post-verdict checkpoint feature finalizes the
   milestone-status record and amendment entries.)

## Acceptance criteria (each independently checkable)

1. All five gates pass from the worktree root; E2E harness passes (tester may
   extend scenarios for the signed-in flow; `first-launch` still passes).
2. Vitest/DOM: signed-in home shows the identity line with display name and
   role; sign-out returns to login; signed-out navigation to any route shows
   login; direct `/accounts` as non-PM shows "Not authorized".
3. CSS check (grep + build-report note): `html`/`:root` base font-size ≥16px
   present; button/input min-height 44px present; zero `box-shadow`,
   `gradient`, `border-radius` in `src/**`.
4. `docs/testing/m1.md` exists and covers every listed step, each with an
   expected result; no step requires repo tooling beyond a browser.
5. `AGENTS.md` "Current state" mentions the M1 build state and the testing
   guide path.

## Out of scope

Service worker/offline (M4); deploy enablement (hosting credentials are a
human setup step; the M0 pipeline stays disabled until then); push/email
digests (M7); task content (M2); manifest/icon changes.
