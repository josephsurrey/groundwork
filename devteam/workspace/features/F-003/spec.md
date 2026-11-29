# F-003 — M1: staff account management + PM role gating (PM creates staff logins)

- Milestone: M1 (Accounts & setup) — build feature 3 of 5. Kind: build.
- References: design doc §7.12 (PM creates staff logins), §7.2 (roles:
  property manager / gardening team / lawn team), §5 (staff display names
  required), §7.17 (correct-forward, never delete).
- Depends on: F-002 merged (sessions, roles on the auth seam).

## Design decision (planner, conservative default)

Client-side Supabase `signUp` for "PM creates staff login" is **rejected**:
with email confirmation off it is open self-signup; with it on it requires an
email round-trip. Instead the Supabase adapter implements account creation
through a minimal Supabase Edge Function (`create-staff`) that verifies the
caller's JWT carries role `property-manager` and calls the admin API; the
service-role key lives only in edge-function env config, outside the repo
(§7.13 migration-policy analogue). The stub provider implements the same
operation in-memory/localStorage. Deploying/verifying the function live needs
the hosted project (human setup step) — tests cover the stub path and a
mocked HTTP path; live-path tests skip without creds.

## Scope

1. Seam additions: `listAccounts()`, `createAccount({email, password,
   displayName, role})`, `setAccountEnabled(id, enabled)`. **No delete API** —
   disable only (§7.17).
2. Accounts screen (`/accounts`): nav link visible only to
   `property-manager`; other roles navigating directly see an explicit
   "Not authorized" message (heading + `role="alert"`). Utilitarian list
   rows: email, display name, role, enabled flag.
3. Create-account form: labeled fields; validation — email format, non-empty
   display name, role one of the three §7.2 roles, password ≥8 chars.
   Success → row appears in list; duplicate email → visible error.
4. Stub: account persists (localStorage); a disabled account cannot sign in.
5. Supabase impl: `create-staff` edge function source + adapter call;
   function reads its key from env, never embeds it.
6. E2E (tester-owned additions as needed): PM signs in → opens Accounts →
   creates a staff account → new staff signs in with those creds (stub-backed).

## Acceptance criteria (each independently checkable)

1. All five gates pass from the worktree root; E2E harness passes.
2. Vitest: PM `createAccount` succeeds and the account appears in
   `listAccounts` with the chosen role; a non-PM caller is rejected by the
   provider; non-PM UI shows "Not authorized"; a disabled account's
   `signIn` fails with a clear error; duplicate email rejected; empty
   display name rejected.
3. Grep check: the seam exposes no account-deletion method (disable only).
4. Edge-function source contains no embedded key (env-only); `secret-scan`
   passes; no env values committed.
5. E2E scenario covers the PM-create → staff-sign-in loop on the stub.

## Out of scope

Editing display names/roles after creation (correct-forward notes deferred;
not required by §7.12 for M1); password resets; team queues/claims (M3);
resident fields (M2); deleting accounts (§7.17 forbids).
