# PROP-5 — The Supabase adapter's live path is never exercised by gates; fold a live-path check into F-005

**Problem.** All gate runs execute the unit suite with the live-Supabase tests permanently skipped, because they require credentials the gates never have. The Supabase adapter (`src/data/supabase.ts`, 8.3KB) therefore ships merged with its real-network path unexercised by any automated check — only its stubbed/mocked path is tested.

**Evidence.**
- `src/data/supabase.test.ts` L350: `describe.skipIf(!LIVE_URL || !LIVE_KEY)("live Supabase path", …)` — with no `LIVE_URL`/`LIVE_KEY` in gate environments, the whole block skips every run.
- Measured gate run 2026-11-30: 91 passed | 4 skipped (95 total). The 4 skips are exactly the conditional blocks: LoginScreen.test.tsx L106 `it.skipIf(!HAS_LOCAL_STORAGE)`, stub.test.ts L288 and L550 (same guard), and the live-Supabase describe above (its internal tests count as the remainder).
- Coverage map (src modules vs co-located test files, from file inventory): tested — App, LoginScreen, AccountsScreen, data/index, data/stub, data/supabase (mocked path); untested — roles.ts (11-line label map, low risk), main.tsx (bootstrap; covered indirectly by smoke/E2E), types.ts / vite-env.d.ts (declarations only).
- F-005 in `workspace/queue.json` is already a "verify" feature ("pre-stage-review verification pass") — the natural vehicle.

**Proposed change.** Two small actions, both foldable into F-005's verification checklist: (a) run the live-Supabase describe once with credentials supplied via environment variables at run time only (never committed; `pnpm secret-scan` covers the repo) and record the result in the F-005 test report; (b) document in the M1 manual testing guide that the live adapter path is verified manually/at verify-features, not by routine gates. Optionally add a 3-line test pinning `roles.ts` label completeness.

**Risk.** Low. (a) needs real Supabase creds available at run time and a reachable project; if unavailable, record "not run — no creds" rather than blocking. No production data is touched if the tests use their existing test-tenant fixtures (as the skipped describe already assumes).

**Estimated size.** S.
