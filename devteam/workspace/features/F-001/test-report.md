# F-001 test report — M1 groundwork: app shell hardening + data-layer abstraction + login screen skeleton

- Tester: gv-tester, branch `devteam/F-001` (builder commit `0df5c94`, tester commit `af976f1`)
- Verdict: **PASS** — all gates green, all six acceptance criteria verified, no blocker/major findings.

## (a) CHECKING — mechanical verification

| Claim in build report | Verified how | Result |
| --- | --- | --- |
| All five gates pass | Re-ran each from the worktree root (final run, after all tester edits) | `lint` exit 0; `typecheck` exit 0; `test` exit 0 — **Test Files 3 passed (3), Tests 18 passed (18)**; `secret-scan` exit 0 — "ok — 47 file(s) scanned, no credential patterns found."; `smoke` exit 0 — `SMOKE:{"ok":true,"checks":{"build":true,"httpStatus":200,"hasGroundwork":true,"hasMountPoint":true}}` |
| E2E `first-launch` unchanged and passing | Ran harness twice (baseline + final). `first-launch.mjs` byte-identical to `devteam/main`'s copy (no edits). | `E2E_SUMMARY:{"ok":true,"scenarios":[{"name":"first-launch","ok":true,"checks":5,"failed":0},{"name":"login-skeleton","ok":true,"checks":10,"failed":0}]}` — both runs, no flakes |
| AC 3(a) provider resolves stub when Supabase env absent | `src/data/data.test.ts` — `resolveDataProviderName({})` → "stub"; each value alone → "stub"; both → "supabase" | passing |
| AC 3(b) labeled inputs + named button | `src/LoginScreen.test.tsx` — `getByLabelText("Email"/"Password")`, `getByRole("button", { name: "Sign in" })`; re-verified in the real browser via new E2E scenario `login-skeleton` (`getByLabel`/`getByRole`) | passing |
| AC 3(c) submit shows not-available in `role="alert"` | jsdom test + E2E: filled credentials, clicked Sign in, `getByRole("alert")` text contains "Sign-in is not available yet" | passing |
| AC 3(d) `app-shell` testid + "Groundwork" | jsdom test + pre-existing `App.test.tsx` + E2E `first-launch` shell-text check ("Groundwork\nEmail\nPassword\nSign in") | passing |
| AC 4 zero `box-shadow`/`gradient`/`border-radius` in `src/**` (CSS/TSX/TS) | Independent ripgrep over `src/*.{css,tsx,ts}` | **No matches found** |
| AC 5 amendment dated 2026-11-30, quoted in build report | Read the actual diff hunk in `docs/superpowers/specs/2026-11-29-groundwork-design.md` | item (d) appended to the existing 2026-11-30 entry; text matches the build-report quote word-for-word |
| AC 6 no image/PDF read or added; no env values committed | Diff name-list scan (`.env`, `.png`, `.jpg`, `.pdf`, `.ico`) → none; no `.env` file in the worktree; worktree clean; `secret-scan` green | verified |
| Boots cleanly when `GROUNDWORK_DATA_URL` set | Unit test `createDataLayer({ backendUrl: ... })`, plus I ran the full E2E harness with `GROUNDWORK_DATA_URL=http://127.0.0.1:54321` set in the process env | E2E PASSED (both scenarios, 15 checks) |

### Tester test additions (commit `af976f1` on `devteam/F-001`)

Failure paths, boundaries, regressions the builder's suite did not cover — all passing:
- `LoginScreen.test.tsx`: signIn **rejects** → generic "Sign-in failed. Please try again." in the alert (catch path); **double-submit while pending** → `signIn` called exactly once (disabled/guard); **stale error cleared** and button disabled during a second pending attempt; **empty state** renders no alert before any submit.
- `data.test.ts`: `createSupabaseData` **throws without full config** (guard, both single-value cases); supabase-configured layer **boots and reports unavailable identically to the stub** (parity until F-002); stub `signOut` resolves, `onAuthChange` unsubscribe idempotent.

### Tester E2E addition (harness repo, `devteam/e2e/scenarios/login-skeleton.mjs`)

`login-skeleton` — 10 checks, DOM/a11y only: login-screen region inside app shell; `h1` "Groundwork" (role heading, level 1); `getByLabel("Email"/"Password")` visible; `getByRole("button", { name: "Sign in" })` enabled; **empty submit** → alert shows the stub refusal message (refusal path, not just happy path); **credential submit** → alert shows "Sign-in is not available yet"; button **re-enabled after failure** (retry); no console/page errors. `first-launch` untouched.

## (b) EXPLORATORY PROBE — one bounded pass

**Charter (written before probing):** Probe the F-001 login skeleton and data seam for (1) claim-consistency with the spec, the design doc amendment, and AGENTS.md (stub-default selection, `GROUNDWORK_DATA_URL` boot, contractual shell testid/text, utilitarian styles); (2) the submit loop under user-hostile input (empty, repeated, retry) in the *real* browser, not just jsdom; (3) env-config boundary behavior (empty/whitespace values); (4) a11y contract (labels, alert role, disabled state). Risks: the skeleton silently diverging from what F-002 will wire, and an env edge selecting the wrong provider.

**SFDIPOT coverage:** Structure — read (seam, LoginScreen, styles, diff); Function — unit + real-browser E2E incl. refusal/retry; Data — env boundaries (empty → stub unit-tested; whitespace → code-read, note below); Interfaces — a11y labels/alert/button verified in jsdom *and* chromium; Platform — Vite preview + chromium via harness; real phones not covered (human); Operations — gates, harness, commit hygiene, `GROUNDWORK_DATA_URL` hook exercised for real; Time — no timers; submit race covered by double-submit test.

**FEW HICCUPPS oracles applied:** Claims — every build-report claim re-derived from evidence above; the amendment quote matches the diff word-for-word. Purpose — honest refusal ("Sign-in is not available yet") serves the field capture→done loop by not faking progress (design doc §1–§2). Product — stub and supabase adapters behave identically, as disclosed; injectable auth keeps tests deterministic. Users' desires — entered email/password persist across a failed attempt (controlled inputs); nothing is lost at this scope. Comparable products — standard login conventions (`type="email"`, `autoComplete="email"/"current-password"`).

**Findings:**
- **blocker:** none.
- **major:** none.
- **minor:** none.
- **note:** `resolveDataProviderName` treats whitespace-only env values as present (`" "` truthy) → would select the supabase adapter. Benign in M1 (both adapters are stub-parity), but F-002 should trim/validate env values before wiring the real client.
- **note:** The E2E harness does not currently set `GROUNDWORK_DATA_URL`, so the AC's "set by the E2E harness" clause was exercised by my own env-var harness run (passed) plus the unit test. Builder's Vite env-visibility disclosure is accurate; if the harness ever needs the URL inside the app, it must be exposed as `VITE_GROUNDWORK_DATA_URL`.
- **note:** The contractual `h1` "Groundwork" lives inside the login-screen region, so the shell loses its `h1` once F-002 replaces the login screen — F-002/F-004 must keep an `h1` in the signed-in shell (builder disclosed this too).
- **note:** Double-submit guard passes, but with the instant stub the disabled state is momentary; the guard gets real exercise only when F-002's async sign-in lands.

## (c) COVERAGE OBTAINED / NOT OBTAINED

**Obtained:** all six ACs mechanically verified with independent evidence; failure/boundary/regression unit coverage (18 tests); real-browser E2E of the new UI incl. refusal, empty-submit, retry paths; harness run with `GROUNDWORK_DATA_URL` set; flat-design grep; amendment-text comparison; secret/env/asset checks.

**Not obtained:** visual judgment on real devices (phone viewport sizes, sunlight legibility, gloved tap targets — computed min-heights verified in CSS only); real Supabase behavior (deferred to F-002 by design — the supabase adapter is stub-parity, so no network/auth code path ran); multi-browser/platform matrix (chromium only, per harness); keyboard-only navigation and screen-reader announcement timing beyond role semantics; F-002+ features (out of scope).

## (d) For the human to check by hand

- Phone-viewport rendering of the login form (32rem max-width, 44px targets — dimensions verified in CSS, not on a device) and legibility in field sunlight.
- Nothing else — no security, data-loss, spend, or irreversible-external-action risks found.
