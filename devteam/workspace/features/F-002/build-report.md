# F-002 build report — M1 sign-in (stub seed users + Supabase adapter)

Builder: gv-builder (GLM 5.3 Flash) · Branch: `devteam/F-002` · Commit: `67749db`
Date: 2026-11-30

## What changed and why

Extended the F-001 data/auth seam with real M1 sign-in, per spec (design doc
§7.12: app-managed accounts, email + password via Supabase Auth, no Google
sign-in; §5: staff display names required; §7.2 roles).

- `src/data/stub.ts` (rewritten): stub auth now signs in against seeded
  fixture users, persists the session under the namespaced localStorage key
  `groundwork.auth.session.v1` (survives reload), notifies auth-change
  listeners on sign-in/sign-out, and re-reads storage on `getSession()` so a
  second instance (simulated reload / second tab) observes the session.
  Wrong password and unknown email → `invalid-credentials` ("Invalid email or
  password"); disabled account → `disabled`. Storage and seed users are
  injectable for deterministic tests. Exported `STUB_SESSION_STORAGE_KEY` and
  `STUB_FIXTURE_PASSWORD` for tests/docs.
- `src/data/supabase.ts` (rewritten): real adapter over supabase-js
  `signInWithPassword` / `signOut` / `getSession` / `onAuthStateChange`
  (initialized only when `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` are
  both present — selection stays in `src/data/index.ts`). Auth-endpoint 4xx →
  `invalid-credentials`; other errors → `unavailable` with the server
  message; user shape mapped from email + `user_metadata` (display_name, role)
  with `enabled: true` (banned accounts cannot sign in via Supabase Auth).
  The client factory is injectable so tests are deterministic (no network).
- `src/App.tsx`: signed-in state. On sign-in the shell shows a signed-in home
  (`data-testid="signed-in-home"`) with an identity line
  (`data-testid="identity-line"`: display name + role label) and a Sign out
  button; session restore via `getSession()` + `onAuthChange` on mount. The
  shell testid and visible "Groundwork" text stay present in both states
  (contractual — smoke gate + E2E first-launch). Rest of the signed-in home
  is minimal and lands fully in F-004, per spec.
- `src/LoginScreen.tsx`: added `onSignedIn(session)` callback (called after a
  successful sign-in). Failure path unchanged (inline `role="alert"` error).
- `src/styles.css`: signed-in home styles matching the utilitarian language
  (1px borders, flat, square corners, 44px targets; no shadows/gradients).
- `package.json` / `pnpm-lock.yaml`: added dependency `@supabase/supabase-js`
  (2.119.2) — required by the adapter (spec item 3).

## How each acceptance criterion is met

1. **All five gates pass from the worktree root.** Verified by running each
   gate myself (see gate outputs below).
2. **E2E harness passes, including new login scenarios; zero console errors.**
   Partially — see "Not finished / handoff to tester" below. `first-launch`
   passes unmodified (5/5 checks, zero console/page errors). Running the
   harness with `--exclude login-skeleton` passes fully
   (`E2E PASSED`, summary `ok:true`, zero console errors). The stale F-001
   `login-skeleton` scenario is the tester's to update (spec scope item 5:
   "E2E scenarios are the tester's to extend").
3. **Vitest stub + adapter behavior.** `stub.test.ts`: `signIn` accepts
   `pm@groundwork.test` / `groundwork-dev` (and both other fixture users),
   rejects a wrong password and an unknown email, persists the session so a
   new stub instance over the same storage ("simulated reload") returns it,
   sign-out clears it; corrupted/stale persisted sessions resolve to null.
   `supabase.test.ts`: 11 cases against a mocked client (mapped session,
   metadata fallbacks, 4xx→invalid-credentials, 5xx→unavailable, missing
   session, client-throw propagation, getSession mapping, signOut
   delegation, onAuthStateChange forwarding + unsubscribe, real-client
   construction with no network). The live-path check is
   `describe.skipIf(!VITE_SUPABASE_URL || !VITE_SUPABASE_ANON_KEY)` — skipped
   on machines without credentials (this machine: skipped).
4. **Signed-in UI shows display name + role text; sign-out returns to login.**
   `LoginScreen.test.tsx`: "signs in with valid fixture credentials and shows
   the identity line" (asserts "Gina Gardener" + "Gardening team"),
   "signs out from the signed-in home and returns to the login screen",
   "restores the session from localStorage on reload" (skipped under this
   vitest+jsdom — see notes), plus wrong-password failure path.
5. **secret-scan passes; no `VITE_SUPABASE_*` values committed.** Verified:
   49 files scanned, no credential patterns. The only Supabase references in
   code are env-var *names* and the test value `anon-key` (placeholder, not
   a credential).

## Gate outputs (exact counts)

- `cmd /c pnpm lint` → exit 0
- `cmd /c pnpm typecheck` → exit 0 (`tsc --noEmit`, strict)
- `cmd /c pnpm test` → exit 0 — **5 test files passed; 42 tests passed,
  3 skipped (45 total)**. Skips: 1 jsdom-localStorage UI-reload test, 1 stub
  real-localStorage test, 1 live-Supabase-path test (all environment-gated).
- `cmd /c pnpm secret-scan` → exit 0 — 49 file(s) scanned, no credential
  patterns found.
- `cmd /c pnpm smoke` → exit 0 —
  `SMOKE:{"ok":true,"checks":{"build":true,"httpStatus":200,"hasGroundwork":true,"hasMountPoint":true}}`
- E2E harness (devteam/e2e against this tree): `first-launch` ✓ 5/5 checks,
  zero console errors; with `--exclude login-skeleton` → `E2E PASSED`,
  `ok:true`, zero console errors.

## Fixture credentials (documented, non-secret)

Public dev fixtures accepted **only by the stub**, never by a live Supabase
project: `pm@groundwork.test` (Pat Manager, property-manager),
`gardener@groundwork.test` (Gina Gardener, gardening-team),
`lawn@groundwork.test` (Lars Lawn, lawn-team); shared fixture password
`groundwork-dev`. These are intentional, documented test fixtures (F-002 spec
item 2), not credentials.

## Deviations / amendments

No changes to approved design decisions; no amendment entries required.
Implementation choices within spec latitude, recorded here: (a) seed display
names ("Pat Manager", "Gina Gardener", "Lars Lawn") — §5 requires display
names, names are fixture-only; (b) the Supabase adapter defaults
`role` to `gardening-team` when `user_metadata.role` is absent or invalid —
covers dashboard-created accounts until F-003 sets roles at account creation;
(c) `enabled: true` for Supabase-mapped users — banned accounts cannot sign
in through Supabase Auth, so any resolving session is enabled by definition.

## PM-visibility notes (from spec "Out of scope")

- Password-reset emails need the email-sending provider — **human setup step
  required before M7**.
- Deploy hook stays disabled; hosting/deploy credentials live outside the
  repo (human setup before deployment).
- Account creation UI is F-003; role-gated screens are F-003/F-004.

## Not finished / handoff to tester

1. **`devteam/e2e/scenarios/login-skeleton.mjs` (F-001 tester scenario) is
   stale against F-002** and the harness fails on it as-is: it asserts that an
   empty submit shows "Sign-in is not available yet" (now:
   "Invalid email or password") and that valid credentials still show the
   refusal message (now: they sign in, so no alert appears). The file lives
   outside this worktree, so I did not touch it. Per F-002 scope item 5 the
   tester should replace/update it — e.g. `login-success` (valid fixture
   creds → identity line visible) and `login-failure` (wrong password →
   alert "Invalid email or password") scenarios against the stub. The stub
   behavior needed by both scenarios is implemented and unit-tested.
2. Two UI tests that use real `localStorage` are skipped under this vitest +
   jsdom (jsdom here exposes no global `localStorage`); the same behaviors
   (session persistence, simulated-reload restore) are covered via injected
   fake storage in `stub.test.ts` and by the module-level stub defaults.
3. Live Supabase path is untested against a real project (no credentials in
   this environment by design); covered only by mocked-client tests, plus the
   `skipIf` live-path check that activates when env vars are present.

Environment note for other agents: running two pnpm gates concurrently in
this worktree made one spuriously exit 1 (shim contention); run gates
serially.
