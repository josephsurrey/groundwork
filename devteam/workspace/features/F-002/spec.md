# F-002 — M1: sign-in against pluggable auth backend (stub seed users + Supabase adapter)

- Milestone: M1 (Accounts & setup) — build feature 2 of 5. Kind: build.
- References: design doc §7.12 (app-managed accounts; email + password via
  Supabase Auth; no Google sign-in; ~5–20 accounts), §6 (Hosting & data), §5
  (staff display names required); F-001 spec (seam + amendment entry).
- Depends on: F-001 merged (data/auth seam, login skeleton).

## Scope

1. Extend the F-001 seam with auth methods: `signIn(email, password)`,
   `signOut()`, `getSession()`, `onAuthChange(cb)`. User shape: email, display
   name, role (`property-manager` | `gardening-team` | `lawn-team` per §7.2),
   enabled flag.
2. Stub auth implementation: seeded fixture users (documented, non-secret):
   `pm@groundwork.test` (property-manager), `gardener@groundwork.test`
   (gardening-team), `lawn@groundwork.test` (lawn-team), shared fixture
   password `groundwork-dev` (public dev fixture, not a credential). Valid
   creds → session; wrong password → error. Stub session persists across
   reload via a namespaced localStorage key.
3. Supabase adapter: `supabase-js` `signInWithPassword` / `signOut` /
   `getSession` / `onAuthStateChange`, initialized only when
   `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` are present. Adapter tests
   use a mocked client (deterministic, no network) and skip live-path checks
   when env is absent, so gates pass on machines without credentials.
4. Wire the login screen: valid creds → signed-in state; invalid → inline
   error with `role="alert"`. Once signed in, shell shows an identity line
   (display name + role) and a sign-out control; rest of signed-in home is
   minimal and lands fully in F-004.
5. E2E scenarios are the tester's to extend (M0 plan Task 3 Step 2). The
   tester may add `login-success` / `login-failure` scenarios against the
   stub. `first-launch` must still pass unmodified (fresh browser context →
   signed-out → login screen still renders `app-shell` + "Groundwork").

## Acceptance criteria (each independently checkable)

1. All five gates pass from the worktree root.
2. E2E harness passes, including new login scenarios; zero console errors.
3. Vitest: stub `signIn` accepts `pm@groundwork.test` / `groundwork-dev` and
   rejects a wrong password; `getSession` returns the session after a
   simulated reload (localStorage-backed); Supabase adapter tests pass with a
   mocked client and are skipped without env vars.
4. Signed-in UI shows current user's display name and role text; sign-out
   returns to the login screen (testing-library assertions).
5. `secret-scan` passes; no `VITE_SUPABASE_*` values committed; fixture
   credentials documented in the spec/report as non-secret.

## Out of scope

Account creation (F-003); password-reset emails (needs the email-sending
provider — human setup step before M7; PM-visibility note in the build
report); role-gated screens (F-003/F-004); offline (M4); HTTPS/hosting
(deployment credentials live outside the repo; deploy hook stays disabled).
