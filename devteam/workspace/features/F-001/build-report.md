# F-001 build report — M1 groundwork: app shell hardening + data-layer abstraction + login screen skeleton

- Branch: `devteam/F-001` (created from `devteam/main`), commit `0df5c94`
  `feat: M1 data seam, login skeleton, shell hardening (F-001)`
- Status: complete. All acceptance criteria met; nothing unfinished.

## What changed and why

1. **Data-layer abstraction (`src/data/`)** — per the F-001 spec's recorded
   design decision, all app data/auth access now goes through one typed seam:
   - `src/data/types.ts` — `GroundworkData`, `GroundworkAuth` (signIn /
     signOut / getSession / onAuthChange, exactly the methods F-002's spec
     lists), `GroundworkUser`, `GroundworkSession`, `GroundworkSignInResult`,
     `GroundworkRole` (per design doc §7.2), and `DataProviderConfig`.
     No M2+ speculation.
   - `src/data/stub.ts` — deterministic in-memory stub; the default provider.
     F-001 skeleton: `signIn` always returns
     `{ ok: false, reason: "unavailable", message: "Sign-in is not available yet" }`;
     F-002 populates seeded users + localStorage session.
   - `src/data/supabase.ts` — Supabase-backed provider skeleton, selected
     only when both `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are
     present; until F-002 wires supabase-js it behaves like the stub so an
     environment with credentials still boots cleanly.
   - `src/data/index.ts` — `resolveDataProviderName` (absent/any-missing env →
     stub), `createDataLayer`, and the app singleton `data` built from
     `import.meta.env`. `GROUNDWORK_DATA_URL` (M0 plan Task 5 Step 1 hook) is
     read into `DataProviderConfig.backendUrl` (both `VITE_GROUNDWORK_DATA_URL`
     and process-level spelling, defensively) and the app boots cleanly with
     or without it; the stub ignores it by design until a backend-backed
     adapter lands.
2. **Login screen skeleton (`src/LoginScreen.tsx`)** — rendered inside the
   root `<main data-testid="app-shell">`: `data-testid="login-screen"`
   region, `h1` "Groundwork" (`aria-labelledby`), labeled email + password
   inputs (`type`/`autoComplete` set), a "Sign in" submit button (accessible
   name; disabled while submitting), and a conditional `role="alert"` error
   region. Submitting against the stub shows "Sign-in is not available yet"
   (wiring lands in F-002). `App.tsx` now mounts `LoginScreen` with the
   singleton `data.auth` (injectable prop for tests).
3. **Shell hardening (`src/styles.css`, imported in `main.tsx`)** — base
   utilitarian styles: plain white background, `#1a1a1a` text/borders,
   1px borders, flat surfaces, square corners, 16px base text, 44px minimum
   height on inputs/buttons. No new binary/image assets.

## Acceptance criteria

1. **All five gates pass** — exact outputs below.
2. **E2E harness passes with `first-launch` UNCHANGED** —
   `E2E_SUMMARY:{"ok":true,"scenarios":[{"name":"first-launch","ok":true,"checks":5,"failed":0}]}`;
   no files under `devteam/e2e/` were touched (scenario file read-only).
3. **Vitest asserts** —
   (a) `resolveDataProviderName({})` → `"stub"` (and each env value alone →
   stub; both → `"supabase"`) in `src/data/data.test.ts`;
   (b) labeled email/password inputs + named submit button
   (`getByLabelText`, `getByRole("button", { name: "Sign in" })`) in
   `src/LoginScreen.test.tsx`;
   (c) submitting credentials shows "Sign-in is not available yet" in an
   element found via `findByRole("alert")`;
   (d) `app-shell` testid present and `container.textContent` contains
   "Groundwork" (also covered by the pre-existing `App.test.tsx`).
4. **Grep check (zero flat-design violations)** —
   `Select-String -Path src\*.css,src\*.tsx,src\*.ts,src\data\* -Pattern "box-shadow|gradient|border-radius" -AllMatches`
   → result: **no matches** ("GREP_CLEAN: zero box-shadow/gradient/border-radius declarations in src/**"). Note: even `border-radius: 0`
   is absent — square corners come from CSS defaults, so the literal
   declarations never appear.
5. **Design doc Amendment record dated 2026-11-30 entry added** (item (d) of
   the existing 2026-11-30 entry, in
   `docs/superpowers/specs/2026-11-29-groundwork-design.md` §Amendment
   record). Quoted text:
   > (d) Data-layer abstraction decision (F-001, resolving the open question
   > left by M0 plan Amendment 2026-11-29): all app data/auth access goes
   > through one typed seam (`GroundworkData` / auth methods) with two
   > implementations — a deterministic stub (default when Supabase env config
   > is absent; used by vitest and the E2E harness) and a Supabase-backed
   > adapter selected only when `VITE_SUPABASE_URL` +
   > `VITE_SUPABASE_ANON_KEY` are present (keys stay outside the repo;
   > secret-scan enforces).
6. **No image/PDF files read or added; `secret-scan` passes; no env values
   committed.** New test values (`example.supabase.co`, `anon-key`,
   `pm@groundwork.test` / `groundwork-dev`) are inert placeholders; the
   F-002 fixture password is not used as a credential anywhere here.

## Gate outputs (exact)

| Gate | Result |
| --- | --- |
| `cmd /c pnpm lint` | exit 0 (clean) |
| `cmd /c pnpm typecheck` | exit 0 (clean) |
| `cmd /c pnpm test` | exit 0 — **Test Files 3 passed (3), Tests 11 passed (11)** |
| `cmd /c pnpm secret-scan` | exit 0 — `SECRET-SCAN: ok — 47 file(s) scanned, no credential patterns found.` |
| `cmd /c pnpm smoke` | exit 0 — `SMOKE:{"ok":true,"checks":{"build":true,"httpStatus":200,"hasGroundwork":true,"hasMountPoint":true}}` |
| E2E harness (unchanged `first-launch`) | exit 0 — `E2E_SUMMARY:{"ok":true,"scenarios":[{"name":"first-launch","ok":true,"checks":5,"failed":0}]}` (includes "no console/page errors") |

## Deviations / notes

- **New dev dependencies** (not covered by an approved doc; recorded here and
  not as a design-doc amendment since test tooling is delegated outside the
  design doc's scope): `jsdom` 31.0.1, `@testing-library/react` 16.3.3,
  `@testing-library/dom` 10.4.2 — dev-only, for jsdom-environment component
  tests required by AC 3(b)/(c) (vitest's default environment is `node`;
  per-file `// @vitest-environment jsdom` pragma used so other tests are
  unaffected). No runtime dependencies added; `@supabase/supabase-js`
  intentionally deferred to F-002.
- **`GROUNDWORK_DATA_URL` visibility**: Vite only exposes `VITE_*`-prefixed
  variables to client code, so the harness's process-level value is not
  directly readable in the browser bundle. `src/data/index.ts` reads both
  `VITE_GROUNDWORK_DATA_URL` and `GROUNDWORK_DATA_URL` defensively; the AC
  ("boots cleanly when set") is met and unit-tested. If the E2E harness later
  needs the URL to reach the app, it should expose it as
  `VITE_GROUNDWORK_DATA_URL` (tester's call in a later feature).
- **h1 placement**: the contractual `h1` "Groundwork" lives inside the
  `login-screen` region (per spec scope item 2), so the shell loses its `h1`
  once F-002 replaces the login screen with a signed-in state — F-002/F-004
  must keep an `h1`/branding in the signed-in shell (noted in the
  `LoginScreen.tsx` doc comment).
- **Supabase adapter skeleton**: both providers currently report
  "unavailable" identically; the supabase provider exists so selection,
  config guarding, and tests are real now, with the client wiring in F-002.

## Not finished

Nothing — all spec scope items and acceptance criteria are complete.
