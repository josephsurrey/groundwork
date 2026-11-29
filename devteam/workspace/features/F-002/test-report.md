# F-002 test report — M1 sign-in (stub seed users + Supabase adapter)

Tester: gv-tester (GLM 5.3 Flash) · Date: 2026-11-30
Verified against builder commit `67749db` + tester commit `33d7b66` on `devteam/F-002` (worktree).
E2E scenario changes committed in the e2e sub-repo as `5ba124e`.
The builder's build report was treated as a set of claims; every claim below was re-verified by running the thing myself.

## (a) CHECKING — what was verified mechanically and how

### Baseline reproduction of the builder's claims
- Builder claimed `pnpm test` = 5 files / 42 passed / 3 skipped. Reproduced before any edit: **5 files, 42 passed, 3 skipped (45 total), exit 0**. Builder's claim accurate.
- Builder claimed the stale F-001 scenario `login-skeleton.mjs` fails against F-002. Confirmed by reading it: it asserts `"Sign-in is not available yet"` (F-001 stub behavior) both for empty submit and for valid fixture credentials — the latter now signs in successfully, so the scenario is unfixable as written and was REPLACED (spec scope item 5 gives the tester the scenarios).

### Unit tests (extended)
Added **16 tests** to the builder's suite (committed `33d7b66`):
- `stub.test.ts` +7: empty email/password → `invalid-credentials`; disabled account with wrong password → `invalid-credentials` (documents check ordering); canonical seed email returned for differently-cased input; failed sign-in persists nothing and notifies no listener; persisted session whose seed user has since been disabled resolves to null on reload; `getSession()` null on the same instance after `signOut()`; multiple listeners all notified.
- `supabase.test.ts` +5: whitespace-only `display_name` → falls back to email local part; unrecognized role value (`"admin"`) → `gardening-team` fallback; metadata `enabled:false` still maps `enabled:true` (documented builder deviation (c)); session without email/metadata maps to empty display fields (boundary); status 399 → `unavailable` / 499 → `invalid-credentials` (4xx band edges).
- `LoginScreen.test.tsx` +4: provider `disabled` message shown in alert; provider `unavailable` message shown in alert; empty submit via real App shows `invalid-credentials` alert and no signed-in home; PM sign-in shows "Pat Manager" + "Property manager" and the `app-shell` + "Groundwork" contract survives sign-in (regression).

Final unit result (after last edit): **5 test files, 58 passed, 3 skipped, 0 failed (61 total), exit 0.** Skips (all environment-gated, per spec item 3): 1 jsdom localStorage UI-reload restore, 1 stub real-localStorage, 1 live-Supabase-path (`skipIf` on absent env).

Honest process note: 3 of my new supabase tests initially failed — every failure was a bug in MY test (mock shape misplaced `error` inside `data`; incoherent fixture email), not in product code; fixed the tests, product code untouched. Typecheck also caught one of these before vitest did.

### Gates (FINAL run, after last code/scenario edit — the evidence pass)
| Gate | Result | Exact evidence |
|---|---|---|
| lint | exit 0 | `eslint .` clean |
| typecheck | exit 0 | `tsc --noEmit` clean |
| test | exit 0 | Test Files 5 passed (5); Tests 58 passed, 3 skipped (61) |
| secret-scan | exit 0 | `SECRET-SCAN: ok — 49 file(s) scanned, no credential patterns found.` |
| smoke | exit 0 | `SMOKE:{"ok":true,"checks":{"build":true,"httpStatus":200,"hasGroundwork":true,"hasMountPoint":true}}` |

### E2E (user perspective, real app via vite preview + Playwright chromium, DOM/a11y assertions only)
- Scenario changes: **removed** stale `login-skeleton.mjs`; **added** `login-failure.mjs` (wrong password + empty submit refusals, no signed-in home, retry enabled), `login-persist.mjs` (sign in → reload → session restored without credentials → sign out → login screen → second reload stays signed out), `login-success.mjs` (valid fixture creds → identity line "Gina Gardener"/"Gardening team", no alert, shell contract intact). Committed `5ba124e`.
- Run #1 (pre-final): **PASSED**, 4 scenarios, 29 checks, 0 failed, zero console/page errors.
- Run #2 (FINAL evidence pass, after all edits): **E2E PASSED, exit 0** — `first-launch` 5/5 (unmodified, contractual), `login-failure` 8/8, `login-persist` 8/8, `login-success` 8/8; zero console/page errors in every scenario. No scenario failed or timed out in any run, so no flake re-runs were required.

### Acceptance criteria — verdict each
1. All five gates pass — **verified** (table above, final run).
2. E2E passes incl. new login scenarios, zero console errors — **verified** (run #2, 29/29 checks; runner-level console/page-error check ✓ in all 4 scenarios).
3. Vitest stub signIn accepts `pm@groundwork.test`/`groundwork-dev` and rejects wrong password; `getSession` returns the session after simulated reload (localStorage-backed); adapter passes with mocked client and skips live path without env — **verified** (stub.test.ts, supabase.test.ts as above; live-path `describe.skipIf` confirmed skipped on this machine).
4. Signed-in UI shows display name + role text; sign-out returns to login screen — **verified** (testing-library assertions + E2E `login-success`/`login-persist`).
5. secret-scan passes; no `VITE_SUPABASE_*` values committed — **verified** (gate + grep: only env-var *names* in `vite-env.d.ts`, comments, `import.meta.env` reads, and the non-secret `anon-key` placeholder in tests).

## (b) EXPLORATORY PROBE — bounded, one pass

**Charter.** Explore the built F-002 sign-in in a real browser for risks the scripted suites cannot see: can a tampered `groundwork.auth.session.v1` localStorage entry grant a forged identity or role (Data/Time)? Does the session behave coherently across a second tab (Structure/Interfaces)? Does keyboard-only sign-in work (Operations — field workers with gloves use keyboards poorly; Tab/Enter must suffice)? Does the 375px phone viewport stay overflow-free (Platform)? Does rapid sign-in/out cycling corrupt state (Function/Time)? Is the PWA manifest wired (Claims — design doc §6 PWA)? Riskiest assumed failures: identity forgery via storage, and unusable narrow-viewport layout.

**SFDIPOT coverage:** Structure — App/LoginScreen/data seam (covered by suites + P3 two-tab); Function — sign-in/out/restore/refusals (P2, P4, P6 + suites); Data — localStorage session incl. tampering (P1) and staleness (P3 note); Interfaces — labels, alert role, buttons (E2E scenarios); Platform — 375px viewport + PWA manifest (P2b, P5); Operations — keyboard-only (P2); Time — reload persistence, cycling (P4, login-persist). Not covered: real devices, offline, multiple villages, other browsers (chromium only), live Supabase.

**Findings by severity:**
- **minor (note) — no live cross-tab sign-out sync in the stub.** In the probe, tab B signing out left tab A showing a stale signed-in home until its next reload (`P3 cross-tab sign-out propagation — tab A still shows signed-in home: true`). The stub has no `storage`-event listener; supabase-js does broadcast auth state across tabs, so the production adapter is stronger than the stub here. M1 field use is single-device single-tab; the stale view self-heals on any navigation. Not gating; record for F-003/F-004 parity work if multi-tab matters.
- **No problem found — identity forgery via localStorage blocked.** Forged entry `{"user":{"email":"gardener@groundwork.test","displayName":"Mallory","role":"property-manager","enabled":true}}` yielded the canonical seed identity "Signed in as Gina Gardener (Gardening team)" — `readPersistedSession` rebuilds from seeds, so role/name cannot be escalated by editing storage.
- **No problem found — keyboard-only sign-in** (type email, Tab, type password, Enter) signed in successfully.
- **No problem found — no horizontal overflow at 375px** (DOM geometry: scrollWidth 375 = clientWidth 375; identity line 309/309).
- **No problem found — rapid sign-in/out cycling ×3** stayed consistent.
- **No problem found — PWA manifest linked, HTTP 200, parses, `name: "Groundwork"`** (Claims oracle, design doc §6).
- **No problem found — unknown-email refusal in the real app**: alert "Invalid email or password".

**Oracles used (FEW HICCUPPS):** Claims — design doc §7.12 (app-managed email+password, no Google), §7.2 (three roles; role labels match "Gardening team"/"Property manager"/"Lawn team"), §5 (display names shown); Purpose — sign-in is a fast, low-friction gate to the capture→done loop (§1–§2): one screen, no extra steps, session never lost silently (persists across reload; only explicit sign-out clears it); Product — refusal copy is identical between stub and Supabase adapter ("Invalid email or password"), consistent alert pattern with F-001; Users' desires — fast capture prerequisite, nothing gets lost.

## (c) COVERAGE OBTAINED / NOT OBTAINED

Obtained: all five acceptance criteria mechanically verified; stub happy/failure/boundary/disabled/persistence/tamper-validation; adapter mapping/fallbacks/status-band edges/error propagation/subscription semantics; UI happy/failure/disabled/unavailable/empty-submit/double-click/reload-restore; E2E success/failure/persistence/sign-out + contractual first-launch; cross-tab read; keyboard-only; narrow-viewport overflow (DOM); PWA manifest; console-error cleanliness.

Not obtained (and why): live Supabase sign-in against a real project — no credentials in this environment by design (mocked client + env-gated live-path check only; human/PM should exercise once credentials exist, before M4); real-phone visual quality, sunlight contrast, glove-sized targets — text-only harness cannot judge pixels; other browsers/OS — chromium-only harness; actual PWA install-to-homescreen behavior on a device; offline behavior — explicitly M4; password-reset flow — out of scope per spec (needs email provider, human setup before M7); sign-in rate limiting/lockout — no requirement in spec or design doc, so absence is by design, untested; jsdom localStorage-gated UI-reload tests remain skipped in this environment — the same behaviors are covered via injected fake storage (unit) and real-browser reload (E2E `login-persist`).

## (d) Human checks by hand

- Visual polish on real phones: contrast in sunlight, target size with gloves, on-screen keyboard behavior on iOS/Android — only a human on-device can judge (DOM checks found no overflow at 375px, which is necessary but not sufficient).
- One live Supabase sign-in once `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` exist (before M4 at the latest), to close the mocked-only adapter gap.
- PM-visibility notes carried from the builder's report: password-reset emails need the email provider before M7; deploy hook stays disabled.
