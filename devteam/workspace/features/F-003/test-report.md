# F-003 test report — staff account management + PM role gating (gv-tester)

Branch: `devteam/F-003`, builder commits `2a249da` + `4a3c705` + `bab9748`;
tester commits `f870ca4` + `a30358a` (follow-up test additions). E2E sub-repo
commit `832b1b3`.
**Verdict: FAIL → PASS (4a3c705) → PASS re-verified on `bab9748`** (fix:
authorize the PM gate on app_metadata.role only — a PM-review rework closing a
real privilege-escalation hole). Each transition was verified independently by
gv-tester with a final post-edit full-suite run; see the re-verification
sections below. Original FAIL evidence is retained as the record.

## RE-VERIFICATION 2 — builder's `bab9748` (PM-review rework, 2026-11-30)

`bab9748` responds to a PM review verdict (REJECT) on a real
privilege-escalation hole: the create-staff edge function authorized the
property-manager check with `app_metadata.role ?? user_metadata.role`, and
Supabase lets any signed-in user edit their OWN `user_metadata` (self-service
profile update) — so a staff member could self-grant
`user_metadata.role = "property-manager"` and pass the function's role check,
gaining create-account, list-all-staff-emails, and ban/unban-anyone powers.
Verified independently:

- **Fix content read in full** (`git show bab9748`): authorization in
  `handler.ts` is now exclusively `app_metadata.role === "property-manager"`
  (no user_metadata fallback in the gate — verified in source, lines 172–178);
  PM-created accounts get their role written into admin-only `app_metadata`
  (`user_metadata` carries display only); the client adapter's `mapSession`
  reads `app_metadata.role ?? metadata.role` so client gating matches the
  server's authoritative source; the logic moved to an environment-neutral
  `handler.ts` (deps injected) so the web suite can test it, with `index.ts`
  a thin Deno wrapper passing `Deno.env`; tsconfig now typechecks the handler;
  a dated design-doc amendment (2026-11-30) records app_metadata.role as the
  authoritative authorization source per the AGENTS.md amendment process.
- **Tester-added handler tests (commit `a30358a`)**: 401 on a missing
  Authorization header and on JWT-verification failure (no dispatch), 500
  not-configured when `STAFF_ADMIN_KEY` is absent (no admin client created),
  and the `set-enabled` ban_duration mapping (enabled→`none`,
  disable→`876000h`, response enabled flags asserted) plus the 404 not-found
  path — closing the failure-path gaps the rework's own tests left open.
- **Two tester test bugs found and fixed during checking** (both my fixtures:
  a wrong target email, and a mock returning no updated user where the
  handler correctly demands one); the handler itself was correct throughout.
- **Builder's gate claim for `bab9748` was WRONG on lint**: the committed
  `handler.test.ts` contained an unused mock param (`_init`), which fails the
  repo's eslint config (plain `recommended`, no `_`-prefix ignore) —
  reproduced against the committed file, then fixed in my commit by making
  both mocks use their parameters. Lesson recorded: gate claims are claims.
- **Final full-suite run on HEAD `bab9748` + tester commit `a30358a` (after
  the last code edit, before the verdict write):** lint 0; typecheck 0;
  **test exit 0 — 101 passed, 4 skipped, 0 failed (105 total, 7 files)**;
  secret-scan 0 (55 files); smoke 0; **E2E harness exit 0 — 6/6 scenarios,
  50 checks, 0 failed, 0 console/page errors** (accounts-negative 10,
  accounts-pm-staff 11, first-launch 5, login-failure 8, login-persist 8,
  login-success 8).
- **NOTE (UX, safe failure):** on the Supabase path, a user who self-grants
  `user_metadata.role = "property-manager"` would see the Accounts nav link
  and screen (the client gate falls back to user_metadata for hand-created
  dashboard accounts, per the amendment), but every server call is denied 403
  and the screen refuses them. Deliberate tampering with a safe failure mode;
  the server is the boundary.
- Verdict remains **PASS**: the authorization hole is closed and now tested
  on both the deny and allow paths; all gates green on the final run; no
  blocker/major findings. Human setup consequence (amendment): the hosted
  property-manager account must be provisioned with
  `app_metadata.role = "property-manager"` before the Supabase provider goes
  live.

## RE-VERIFICATION 1 — builder's `4a3c705` (2026-11-30)

The builder's fix commit claims to resolve the major seed-aliasing finding and
the minor invisible-row finding. Verified independently:

- **Fix content read in full** (`git show 4a3c705`): `readAccounts()` now
  returns `copyAccounts(...)` (fresh `{ ...account }` copies) at all five
  fallback sites (no storage, read error, no payload, non-array payload,
  empty payload) — exactly the required fix; `setAccountEnabled` now mutates
  only the copy. `AccountsScreen.handleSubmit` now appends the created
  account's row (sorted) when the post-create `listAccounts()` refetch fails,
  with a new regression test asserting the row stays visible.
  Self-disable guard deliberately not added (documented as a planner
  decision; the fail-safe behavior remains pinned by my committed test).
- **Final full-suite run on HEAD `4a3c705` (after the last code edit, before
  the verdict write):** lint 0; typecheck 0; **test exit 0 — 91 passed,
  4 skipped, 0 failed (95 total, 6 files)** — including my committed leak
  regression test "a FAILED disable does not leak into later instances",
  which failed pre-fix and now passes; secret-scan 0 (53 files); smoke 0
  (`SMOKE:{"ok":true,...}`); **E2E harness exit 0 — 6/6 scenarios, 50 checks,
  0 failed, 0 console/page errors** (accounts-negative 10, accounts-pm-staff
  11, first-launch 5, login-failure 8, login-persist 8, login-success 8).
- Verdict updated to **PASS**: all gates green on the final run, all
  acceptance criteria verified, no blocker/major findings remain. Remaining
  minors: PM self-disable has no guard (planner decision recorded in the fix
  commit; fail-safe behavior pinned by test). Required fixes: none.

## (a) CHECKING — mechanistic verification

All counts from the FINAL full-suite run, executed after the last code and
scenario edit and after commits (`f870ca4` / `832b1b3`), from the worktree root:

| Gate | Exit | Evidence |
| --- | --- | --- |
| lint | 0 | `eslint .` clean |
| typecheck | 0 | `tsc --noEmit` clean |
| test | **1** | **89 passed, 4 skipped (94 total), 1 failed — the failure is the committed leak regression test (fix spec, see EXPLORATORY PROBE). The builder's 83-passed/4-skipped suite remains green. 6 files.** |
| secret-scan | 0 | 53 file(s) scanned, no credential patterns |
| smoke | 0 | `SMOKE:{"ok":true,"checks":{"build":true,"httpStatus":200,"hasGroundwork":true,"hasMountPoint":true}}` |
| E2E harness | 0 | `E2E PASSED` — 6/6 scenarios, 50 checks, 0 failed, 0 console/page errors |

Early-run note: a mid-turn run before my test additions showed the builder's
suite at 83 passed / 4 skipped, exit 0 — that baseline is superseded by the
final post-edit run above.

E2E scenarios (final run): accounts-negative (10 checks, **tester-added**),
accounts-pm-staff (11), first-launch (5), login-failure (8), login-persist (8),
login-success (8).

Scenario re-run record (evidence rule): `accounts-pm-staff` failed ONCE in the
first full harness run after `accounts-negative` was added — its
"seeded accounts are listed" check asserted an exact row count (3) and saw 4
rows, because scenarios share one browser profile per run and the stub has no
delete API (accounts created by an earlier scenario persist). Diagnosed as
deterministic scenario interdependence, not a timing flake; the check was
strengthened (asserts each of the three seed emails by identity instead of a
count — stronger, not weaker) and the full harness re-run passed 6/6. Both
results recorded here per the evidence rule.

### Acceptance-criteria verification (each independently checked)

1. **Gates + E2E** — four of five gates green; `pnpm test` red solely on the
   committed leak regression test (major finding below). E2E 6/6 green. →
   **Not satisfied** while that bug stands.
2. **Vitest coverage** — verified in source and in runs: PM `createAccount`
   succeeds and appears in `listAccounts` with the chosen role
   (stub.test.ts; supabase.test.ts via mocked fetch, incl. request shape and
   caller-JWT header); non-PM caller rejected (stub: signed-out +
   gardening-team; supabase: signed-out without a network call, plus
   tester-added function-verdict pass-through); non-PM UI shows "Not
   authorized" heading + `role="alert"` and never touches the data layer
   (AccountsScreen.test.tsx, App.test.tsx, E2E); disabled account's `signIn`
   fails with "This account has been disabled" (stub + E2E); duplicate email
   rejected case-insensitively (stub + E2E); empty display name rejected
   (stub + E2E). **Satisfied.**
3. **No deletion method** — `git grep -nE "deleteAccount|removeAccount|destroyAccount|deleteUser|removeUser" -- src/`
   → no matches; `data.test.ts` asserts seam keys are exactly
   `createAccount`/`listAccounts`/`setAccountEnabled` on both providers.
   **Satisfied.**
4. **No embedded key** — `STAFF_ADMIN_KEY` appears only in an
   implementation-comment and as `Deno.env.get("STAFF_ADMIN_KEY")`; no `.env`
   files committed anywhere in the repo; secret-scan passes. **Satisfied.**
5. **E2E PM-create → staff-sign-in loop on the stub** — scenario
   `accounts-pm-staff` (PM creates nora@groundwork.test, row shows chosen
   role + Enabled, the new staff member signs in with the created creds) +
   tester-added `accounts-negative` (create → disable → sign-in refusal).
   **Satisfied.**

Tester-added unit tests (commit `f870ca4`): 8-char password boundary accepted
and 7 rejected (stub + UI); create-form role select offers exactly the three
§7.2 roles in order; supabase adapter passes through the function's
`unauthorized` verdict for a non-PM session; PM self-disable fails safe
(session dropped, management refused); empty-accounts-payload falls back to
seeds (isolated fixture); plus the leak regression test.

## (b) EXPLORATORY PROBE

**Charter (written before probing):** Explore the accounts feature beyond the
acceptance criteria for data-integrity and field-usability edges: the disable
loop's failure behavior, PM workflow mistakes (self-disable, duplicates,
disabled-staff sign-in), persistence across reload/restart, storage corruption
and unavailable-storage behavior, and the edge function's contract and env
handling — risks being: lost or phantom account state, role-gating bypass,
and a PM locked out in the field. Oracle set: Claims (design doc §7.12/§7.2/
§7.17, AGENTS.md), Purpose (§1–§2 field capture→done loop), Product
(consistency with the login module's alert patterns), Users' desires (fast
capture, nothing lost).

**SFDIPOT coverage:** Structure — seam shape, no-delete, screen/table/form
structure: **covered**. Function — create/list/disable, gating, validation:
**covered**. Data — persistence, normalization, corruption, unavailable
storage: **covered (+ bug found)**. Interfaces — edge function request
contract (mocked HTTP), env-only key: **covered (mocked only)**. Platform —
chromium E2E under vite preview: **covered**; Safari/iOS private-mode storage
and real phones: **not covered**. Operations — PM workflow and staff sign-in
loop, refusals: **covered**. Time — session and created accounts across
reload, disabled-session invalidation: **covered**; JWT expiry / long-session
behavior: **not covered** (live path).

**Findings:**

- **MAJOR — stub state leak: a FAILED `setAccountEnabled` is reflected as
  applied, and mutations leak across stub instances (src/data/stub.ts).**
  `readAccounts()` returns `[...seedUsers]` — a shallow copy whose elements
  are the module-level `DEFAULT_SEED_USERS` objects — whenever no accounts
  payload is persisted yet, and `setAccountEnabled` then mutates
  `account.enabled` in place. Proven empirically (throwaway vitest probes):
  (1) a disable whose storage write fails returns
  `{ok:false, reason:"unavailable", "Could not save the account"}` yet the
  next `listAccounts()` in the same page load shows the account `Disabled`,
  and later same-load sign-ins as that account are rejected "This account has
  been disabled" even though nothing was saved — inverting the provider's own
  documented guarantee ("report the failure so a create/disable is never
  silently lost"); (2) the mutation persists in module state and leaks into
  every later stub instance in the same JS context (an independent instance
  over fresh storage rejected gardener sign-in with "disabled"); (3) this
  made the vitest suite order-dependent — my empty-payload test passed alone
  and failed in-suite, reproduced 3×. In the real app the leak is bounded
  (single data instance per page load; reload resets) but the reflected-as-
  applied state is user-visible behind any localStorage write failure
  (quota, privacy-mode blocked storage): a PM can believe a leaver is locked
  out when their password still works. The committed regression test
  (`a FAILED disable does not leak into later instances`) fails on
  `expected { ok: false, reason: 'disabled', …(1) } to match object { ok: true }`
  and is the fix spec.
- **MINOR — PM can disable their own account with no guard or confirmation**
  (stub and edge function both allow it). After self-disable the system fails
  safe (session dropped on next load, management refused — pinned by a
  tester-added test), but with a single PM account nobody can re-enable:
  recovery requires clearing localStorage (stub) or the Supabase dashboard.
  Suggest a confirm step or refusing self-disable for the only PM account
  (a planner decision — not required by the spec).
- **MINOR — successful create with a failed list refetch leaves the new
  account invisible** (AccountsScreen.tsx `handleSubmit`): after
  `createAccount` succeeds, the follow-up `listAccounts()` result is only
  applied `if (listed.ok)`; on failure there is no error message and no row.
  Code-read finding, untested (requires an injected flaky adapter); low
  impact, reload shows the account.
- **NOTE — stub persists created passwords in plaintext localStorage**
  (`groundwork.auth.accounts.v1`). Spec-sanctioned ("in-memory/localStorage")
  and fixture passwords are public dev values, but any real password a PM
  types into the stub build lands plaintext on the device; the stub must
  never serve production (Supabase env selects the real provider).
- **NOTE — edge function hardening within spec:** CORS
  `Access-Control-Allow-Origin: *` (auth is still enforced server-side: JWT
  verification + PM role check read in source); `listUsers` perPage 1000 and
  set-enabled's email-by-list-scan are fine for §7.12's "5-20 accounts per
  village".
- **NOTE — edge function internals are untested:** no Deno test runner in the
  gates; the live path skips without creds (as the spec's design decision
  anticipated). Verified by reading, not running.
- **No problem found:** renderer design language holds (grep: no
  box-shadow/gradient/border-radius in src); role labels consistent between
  identity line and accounts screen (shared `src/roles.ts`); labeled fields
  and `role="alert"` regions throughout; zero console/page errors in every
  E2E scenario; nav-link gating and direct-navigation blocking behave
  identically in unit and E2E.

## (c) COVERAGE OBTAINED / NOT OBTAINED

Obtained: all five acceptance criteria checked (AC1 blocked only by the major
finding); unit coverage of every seam method on both providers (happy,
failure, boundary, normalization, persistence, corruption, unavailable
storage); UI unit coverage (gating, validation, duplicate, disable/enable,
error/empty/loading states); E2E from the user's perspective including the
create→sign-in loop, every form refusal, disable→sign-in refusal, restart
persistence (login-persist; stub reload tests); grep-based no-delete and
no-embedded-key checks; renderer-language check.

Not obtained: live verification of the deployed `create-staff` edge function
(needs the hosted Supabase project — human setup step; mocked HTTP and
skip-without-creds only); no Deno-runtime tests of the function internals;
real-device/field conditions (sunlight, gloves, Safari private-mode storage
quota behavior); JWT expiry and long-session behavior; a live second-tab
disable-while-signed-in check (stub invalidates on next read only).

## (d) Human must check by hand

Nothing security-critical. Optional: visual polish of the accounts table and
create form on a real phone (density, tap targets for the Disable/Enable
buttons) — only a human on-device can judge; and the §7.12 human setup step
(`supabase secrets set` + deploy the create-staff function through the gated
pipeline) remains open before any Supabase-backed use.
