# AGENTS.md — Groundwork

Task-management PWA for the gardening & grounds team at a retirement village.
Built by an autonomous dev team (gv-* agents); this file is the shared working
agreement every agent reads first.

## Current state

State as of 2026-12-03 — **M4 (Offline sync) complete; M4 stage review
PASSED** (F-038 verification pass; F-038 pm-verdict `nextStageOk: true`).
Done so far: M1 (Accounts & setup; stage review passed 2026-11-30); M2
(Quick capture, F-007..F-012 — phone capture flow: task + photo +
GPS/free-pin + text, resident-request fields optional at capture, capture
confirmation + recent-captures list; stage review passed 2026-12-01; manual
guide `docs/testing/m2.md`); M3 (Task board, F-017 + F-021..F-024 plus the
F-025 rider — queues by team/specialty incl. Untagged, claim/assign/complete
with role gating, my-tasks filter, task-detail history/evidence + optional
completion photo, lifecycle + append-only events on the data seam, assignee
normalization rider F-025; stage review passed 2026-12-01; manual guide
`docs/testing/m3.md`); M4 (Offline sync, F-033..F-037 — durable offline
outbox with client-minted ids + optimistic local apply, offline app shell SW
(precache + navigation fallback), ordered idempotent outbox flush + refusal
recording, online/offline status + pending-sync surface + manual retry,
offline E2E scenarios + `docs/testing/m4.md`); infra F-013..F-015 (aggregate
`pnpm gates` script; skip inventory/annotation + direct tests for previously
untested modules; Vitest coverage tooling with a measured 95%-lines baseline
threshold) and F-018..F-020 and F-027..F-032 done. The M1
manual testing guide lives at `docs/testing/m1.md`; follow the guides for
the milestone manual test passes. The five dev-team gates (`lint`,
`typecheck`, `test`, `secret-scan`, `smoke`) pass. Next milestone: **M5
(Map & zones)**, queued F-045..F-050, with interleaved infra F-041..F-044
(proposal dispositions PROP-15..PROP-28; ledger
`devteam/workspace/proposals/INDEX.md`). Still absent: scheduling (M6),
notifications push/email (M7), reporting (M8); deploy
enablement remains a human-credentialed step.

## Working agreement

- **No invented studies.** Agents must not fabricate research, statistics,
  citations, or user findings. Every product claim traces to the design doc
  (`docs/superpowers/specs/2026-11-29-groundwork-design.md`) or to code in this
  repo.
- **Dated amendments.** Changes to process or approved design decisions are
  recorded as dated amendment entries (in the design doc's amendment record or
  this file) — never as silent edits.
- **Utilitarian design language.** No shadows, gradients, or rounded cards.
  Plain, dense, functional UI; the work happens on phones in the field, not in
  marketing.
- **Text-only agents.** Agents never read image or PDF files. Tests and E2E
  assert on DOM text and a11y only — never screenshots or pixels.
- **Gates before proposals.** `lint`, `typecheck`, `test`, `secret-scan`, and
  `smoke` must pass (via `cmd /c pnpm <gate>`) before any commit is proposed.

## Amendment record

- **2026-12-02 — F-032 spec-premise correction: `usage.jsonl` never existed; `tokenLog` is the canonical token data source.**
  F-032's spec premised that "F-020's `usage.jsonl` now provides per-turn input
  deltas" for threshold validation. In reality F-020 was STOPPED-blocked per its
  own spec (deliverable 2 NOT DONE) and `devteam/state/usage.jsonl` does not
  exist (verified absent; no code in the tree writes it). The F-032 builder
  instead validated the breaker thresholds against F-020's actually-landed
  artifact — the per-turn `tokenLog` (50 entries in `state.json`, maintained by
  `recordTurnTokens`) — and gv-tester independently recomputed the distribution
  from `state.json` with identical results (builder max 5.69M, 3 turns ≥ 3M;
  tester max 3.12M, 2 ≥ 3M; pm max 1.18M, 1 ≥ 1M; planner/optimizer unkeyed).
  Accepted by gv-pm (PM verdict, F-032) as a data-source substitution, not a
  scope change: `tokenLog` in `state.json` is the canonical per-turn token data
  source until the usage.jsonl landing (deferred orchestrator-side per F-020)
  ever happens. Later features must not cite `usage.jsonl` as an existing
  artifact.
- **2026-12-02 — F-029 (PROP-5) scope widened by tester verification guard.**
  F-029's AC 3 pinned the diff to "the vitest config and in-file environment
  pragmas". The delivered builder change (`b860867`) stays within that scope
  (one jsdom pragma removed from `src/task-summary.test.ts`); the tester then
  added a test-only guard suite (`src/environment-config.test.ts`, commit
  `80df66c`, 5 tests) pinning the resulting classification invariant (node
  default in `vite.config.ts`, no `environmentMatchGlobs`, the 8-suite jsdom
  pragma set, every `.test.tsx` opts in, `task-summary` pure). This exceeds
  the literal AC 3 diff scope but touches no app code, changes no existing
  assertion, and was mutation-checked (re-adding the pragma fails 2/5 guard
  tests). Accepted by PM review as a deliberate scope widening; final test
  totals are 429 passed | 4 skipped (433) vs the pre-F-029 baseline 424 | 4
  (428) — the delta is exactly the 5 guard tests, with the scoping change
  itself A/B-verified count-neutral. Approved by gv-pm (PM verdict, F-029).
- **2026-12-02 — F-036 (AC1) offline-E2E mechanism: mid-session `context.setOffline` used; the F-034 dead-origin rule is scoped to offline page LOADS.**
  AC1's scenario (`offline-sync-retry.mjs`, e2e commit `916edce`) drives the app offline with
  `context.setOffline(true)` mid-session — never loading or reloading the page while
  emulated-offline — because the feature under test is the connectivity seam itself
  (navigator.onLine + the window online/offline events, F-033), which a dead origin never
  flips: a killed server leaves the app reporting Online, so the F-034 dead-origin pattern
  cannot exercise offline capture, the pending count, or the reconnect flush. The F-034
  setOffline failure mode (Chromium failing delivery of service-worker-served
  *parser-initiated* subresources during a document load) is never reached: the scenario
  loads the page once, online, and only then cuts connectivity; SPA hash navigation does not
  re-parse documents. The emulation is context-level and restored in a `finally`, so other
  scenarios are unaffected. This scopes — not replaces — the 2026-12-02 F-034 rule: offline
  LOADS of service-worker-served pages use the dead-origin pattern; mid-session
  connectivity-seam transitions use `setOffline`. Flagged by gv-builder (F-036 build
  report); pending gv-pm review.
- **2026-12-02 — F-034 (AC1) offline-emulation test method substituted: killed second preview
  server instead of `context.setOffline(true)`.**
  AC1's E2E pinned Playwright's `context.setOffline(true)`. The delivered scenario (e2e commit
  `05af9aa`, `offline-shell-revisit.mjs`) instead serves the same `dist` build from a dedicated
  second `vite preview` server on a free port and kills it — real no-coverage semantics, the
  shared harness server untouched. Rationale (builder report, seven independent probe variants):
  Playwright 1.50's `setOffline` breaks Chromium's delivery of service-worker-served *subresource*
  responses — the document arrives but every parser-initiated asset fails `net::ERR_FAILED`,
  blanking the page — while a genuinely dead origin renders the full offline shell; a harness/
  emulation artifact, not app behavior. All app-behavior assertions are identical to what a real
  dead network produces (shell + identity text + `fromServiceWorker` + capture route; 13/13
  checks). Accepted by gv-pm (PM verdict, F-034) as a test-method substitution, not an
  app-behavior change: future offline E2E that exercises service-worker-served pages must use the
  dead-origin pattern, not `setOffline`. The same deviation note covers the revisit scenario's
  allowance for the unavoidable `net::ERR_CONNECTION_REFUSED` console noise of a dead origin —
  exactly that one error text is removed in the scenario's `finally`; all other errors still fail.
- **2026-12-03 — F-037 (deliverable 1c) double-flush trigger mechanism: the browser's own
  reconnection events dispatched through the seam's window listeners, not two Retry-sync taps.**
  Deliverable 1(c)'s "trigger flush twice after reconnect" cannot be performed as two taps of
  the Retry sync control: the control is deliberately disabled once nothing is waiting
  (F-036), and the reconnect auto-flush drains the stub outbox within milliseconds of the
  connectivity flip (observed in the delivered scenario's first run: the first tap's
  actionability poll found the control already disabled — a 30s Playwright timeout, not an
  app defect). The delivered scenario (`offline-double-flush.mjs`, e2e commit `0fb1093`)
  triggers the flush twice after the reconnect deterministically: it dispatches the browser's
  own `online`/`offline` window events (online → offline → online) through the same listeners
  the real browser drives (F-033's seam; onChange fires per transition, so each transition to
  online fires the engine's flush). Both passes run serialized over the same two pending
  records, and the consistency assertions (exactly 2 board rows and 2 recent rows, one per
  captured task; pending 0; retry control disabled afterwards) pin F-035's idempotent-replay
  contract from the user's side. No app behavior changed; the connectivity emulation stays
  context-level, mid-session (no page load or reload while emulated-offline) and restored in
  a finally — the 2026-12-02 F-036 rule, not the F-034 dead-origin rule (no offline page load
  happens). Flagged by gv-builder (F-037 build report); accepted by gv-pm
  (PM verdict, F-037): the double-flush trigger mechanism amendment and the
  AGENTS.md-outside-AC4-allowlist scope extension are both approved — the
  entry's "pending gv-pm review" state resolved at the F-040 M4 stage
  checkpoint, 2026-12-03.
- **2026-12-03 — F-041 (deliverable 3) max-lines disable mechanism: file-level
  `/* eslint-disable max-lines -- <reason> */` block instead of the spec-pinned
  `eslint-disable-next-line max-lines -- <reason>`.** The installed ESLint's
  `max-lines` rule reports its error at the first offending line (~701 for
  max 700; `loc.start.line = lines[max].lineNumber` per
  `node_modules/eslint/lib/rules/max-lines.js`), so a top-of-file
  `disable-next-line` suppresses only line 2 and cannot reach the report —
  verified twice (rule source plus an empirical probe: a 702-line scratch
  file under ESLint 9.39.5 still errored at `701:1` with the next-line
  directive flagged unused; the file-level block exits 0). The standard,
  robust form for a whole-file rule is the file-level disable block. Rule
  strictness unchanged (`{ max: 700 }`, default line counting); the guard
  fails closed for every other file; the only allowance is
  `src/data/stub.ts` (dated 2026-12-03, reason: pending split, explicitly
  out of scope per the F-041 spec). Ratified by gv-pm (PM verdict, F-041):
  mechanism change only — approved.
- **2026-12-03 — F-041 (AC 4) spec-premise correction: `pnpm coverage` was
  NOT green pre-branch; the 95%-lines floor has been red-but-advisory since
  before this feature.** AC 4's literal clause "`pnpm coverage` stays green"
  encoded a false premise: independently measured coverage at
  `devteam/main` @ `ae01a58` was **92.62% lines** (exit 1 — the floor drifted
  silently across the M3/M4 window because coverage sits outside the
  five-gate set per F-015's AC 4; already on record as the PROP-27 decision
  in the design doc's amendment record: advisory, not wired into the five
  gates, F-042 queued to restore, re-checked at every milestone verification
  pass). The split did not drop it: 92.62% → 92.77% (+0.15, independent A/B
  in two checkouts). AC 4 is read for its enforceable intent — "the split
  must not drop global lines coverage below the 95 floor" — which is
  verified satisfied; the spec's own out-of-scope clause assigns the floor
  restoration to F-042, which must land before M5 compounds further. Same
  spec-premise shape as the F-032 amendment (`usage.jsonl` premise).
  Ratified by gv-pm (PM verdict, F-041) — approved.
- **2026-12-03 — F-044 one-line enabler: the `#!/usr/bin/env node` shebang removed from
  `devteam/scripts/run.mjs`.** The F-044 spec's colocated-vitest premise ("cover it with
  a colocated test under `devteam/scripts/` (vitest's repo-wide default include picks up
  `**/*.test.*`; node environment)") implicitly assumed `run.mjs` is vitest-importable.
  It was not: vite-node's SSR transform injects the `__vite_ssr_import__` prelude BEFORE
  the shebang line, leaving `…__vite_ssr_import__("node:url", …);#!/usr/bin/env node`
  mid-script — an invalid token (`new Script` SyntaxError, verified with a live
  vite-node probe; a module with a shebang but no imports imports fine, so only the
  imports+shebang combination breaks). The shebang was unused: both launchers
  (`devteam/run.cmd`, `devteam/once.cmd`) invoke `node scripts\run.mjs`, and no script,
  doc, or CI path executes `./run.mjs` directly. Behavior-neutral one-line deletion in
  the file under change; none of AC 3's protected surfaces (verdict file formats,
  prompt text, breaker thresholds, `src/**`) touched. Flagged by gv-builder (F-044
  build report); ratified by gv-pm (PM verdict, F-044): mechanism change only —
  approved.
- **2026-12-03 — F-045 (M5 zones seam) PM ratifications.** The five flagged items in
  the F-045 build report are ratified under the conservative-default policy: (1) §7.6's
  "the PM or lead draws zones and villas" resolves to **PM-only gating** — the app
  defines no lead role (§7.2 roles: property manager, gardening team, lawn team); a
  lead role may be introduced later by a dated amendment if wanted. (2) Zones are
  **online-managed**: §7.9's offline-op list is task creation, photos, status changes
  and excludes zone CRUD, so both adapters refuse zone reads/writes offline with
  `unavailable` up front — a deterministic refusal, not a doomed request, and nothing
  zone-related rides the outbox. (3) Zone types live in `src/data/zone-types.ts` (the
  700-line module budget, F-041), re-exported through `./types` so every import path
  is unchanged — a file-layout mechanism change only. (4) Zones RLS (migration 0004)
  follows the 0001/0002 precedent: authenticated select; insert with self-attribution
  `created_by = auth.email()`; authenticated update — the PM-only rule is enforced at
  the data seam, and there is deliberately NO delete policy (§7.17). An RLS role
  predicate can be added later as defense-in-depth if wanted. (5) **Retired zones
  remain editable** (name/geometry, audited `editedBy/At`): consistent with §7.6
  "zones are editable ongoing" + §7.17 correct-forward; the contract is pinned by
  `src/data/zones-guards.test.ts` — flip that guard test if the policy ever changes.
  Also recorded: the **advisory** `pnpm coverage` run flakes under parallel workers on
  this machine (pre-existing, not caused by F-045; serial runs are green with floors
  met) — queued infra should run coverage with `--maxWorkers=1` or add a retry; the
  five gates are unaffected. Ratified by gv-pm (PM verdict, F-045).
- **2026-12-03 — F-046 (E2E) AC 3 spec-premise correction + AC 5 test-method scoping.**
  Two flagged items from the F-046 build report, per the F-032/F-034/F-041 precedent.
  (1) **AC 3's "seam write confirmed by reload" encodes a false premise.** The F-045
  stub zones seam is in-memory per page load BY DESIGN (`src/data/stub-zones.ts`
  header: "deterministic in-memory state"; nothing zone-related persists locally per
  the F-045 PM ratifications — zones are online-managed, the durable local layer is
  tasks-only), so a page reload wipes stub zones and cannot confirm any write;
  reload-persistence is observable only against the Supabase adapter, which the E2E
  harness cannot run (no Supabase env, F-001). The enforceable intent — the write went
  through the data seam, not component state — is delivered as a **fresh seam read
  after a re-mount** (Home → back to `#/map` re-mounts MapScreen and refetches via
  `zones.listActiveZones`; the row surviving the fresh read is the confirmation).
  Adding localStorage persistence to stub zones would change F-045's delivered,
  test-pinned stub contract and belongs to its own feature, not silently inside F-046.
  (2) **AC 5's "route abort" needed two harness-visibility mechanics changes** (probe
  evidence in the build report): Playwright's glob `**/arcgisonline.com/**` never
  matches the tile URL (a bare-page probe: glob 0 hits, RegExp 2/2 intercepted,
  naturalWidth 0, zero page errors) so the scenarios use a RegExp pattern; and with
  the offline SW (F-034) controlling the page, BOTH `page.route` and `context.route`
  are blind to the tile requests (live probe: 6 Esri tiles loaded, 0 intercepted) —
  so the map scenarios run with the SW disabled (boot register stubbed to a rejecting
  no-op via `addInitScript`, pre-existing registrations unregistered + one reload).
  This is test-method scoping, not an app-behavior change: the SW never touches
  cross-origin tile traffic (`sw-core.ts` `isExcludedRequestUrl`), tile-failure
  behavior is identical with and without the SW, and the offline scenarios keep
  testing the SW itself. The F-034/F-036/F-037 offline-emulation rules are untouched:
  AC 5 pins request INTERCEPTION, not connectivity emulation, and no offline page load
  happens. Aborted tiles log Chromium's own `net::ERR_FAILED` resource errors per
  request; exactly that one error text is allowed in each map scenario's `finally`
  (the F-034 dead-origin noise-allowance precedent, new error text). Also noted: the
  new nav link required `flex-wrap` on the primary nav (in scope — F-046 deliverable
  5, the 360px check is AC-of-record via F-017's pattern). Flagged by gv-builder
  (F-046 build report); pending gv-pm review.
- **2026-12-04 — F-051 (PROP-29) PM ratifications.** Three flagged items, per the
  F-032/F-041/F-044 precedent. (1) **Spec-premise correction: the spec context's `run.mjs`
  line refs (L1047 compact per-agent/per-turn table; L280/L392) describe the EXECUTING copy
  outside the worktree, not the worktree copy.** The executing copy has the compact table (at
  its ~L1116) but predates the F-032 breaker entirely (PROP-24 outstanding — the staleness
  this feature's detector exists to surface); the WORKTREE copy is the stale one and contains
  no pre-existing per-agent/per-turn token table, so deliverable 2's intent — wire the rollup
  into the MORNING-REVIEW generation path as a clearly titled section — is delivered as a
  fresh section with no pre-existing table modified. (2) **Tester verification fixes ratified
  (commit `54750c0`, red-first evidence):** (a) `buildTokenReport` gained an `agentToRole`
  (agent-name→role) bridge used for the threshold lookup AND firing matching —
  tokenLog.agent is the agent NAME (`recordTurnTokens` stores `config.agents[role] ?? role`;
  live state shows gv-builder/gv-tester/gv-pm) while `sessionInputBreaker` and breaker-note
  firings are keyed by ROLE, so without the bridge the PROP-24 staleness detector was dead on
  arrival (real-data proof: 0 → 26 flagged crossings in the real 50-turn window); (b)
  `Number.isFinite` in the entry filter so NaN/Infinity inputs are skipped ("malformed rather
  than mis-summed") instead of poisoning the window sums. Both are defect fixes within
  deliverable 1's scope, not scope changes. (3) **Interpretation choices recorded** (the spec
  left these open; pinned by the colocated tests): day delta = latest day's input minus the
  most recent earlier day WITH data per feature (null when single-day); a nudge's "its phase
  turn" = the closest earlier same-agent/same-feature turn of the base phase, not flagged
  when absent; "recorded breaker firing" = an `-input-breaker.md` review-note record matching
  agent(role)+phase at or before the turn's end within 6h (a firing lands mid-turn while a
  tokenLog `at` is the turn's end). Also accepted (tester MINOR, cosmetic): the
  threshold-defect line renders the agent NAME with the role's threshold value — 1:1 mapping,
  value correct. Coverage note: `parseBreakerFirings` has never met a real input-breaker note
  (none exists until the breaker goes live at the PROP-24 re-sync); writer/reader verified
  against each other's source; the first real MORNING-REVIEW render at re-sync is the routine
  PROP-24-lane glance (expected: ~26 flagged crossings with the current window). Nothing acts
  on the defect list automatically (the planner reads it at queue time). Ratified by gv-pm
  (PM verdict, F-051).
- **2026-12-04 — F-052 (PROP-30) PM ratifications.** Two flagged items, per the
  F-032/F-041/F-044/F-051 precedent. (1) **`src/node-builtins.d.ts` extended (additive,
  test-support only) despite AC 5's literal "diff confined to `scripts/gate-all.mjs` + its
  tests".** The gate-overlap sandbox test needs mkdtempSync/mkdirSync/rmSync/writeFileSync,
  `node:os` tmpdir, `node:path` delimiter, widened spawnSync options, and a minimal ambient
  `process.env`; the repo deliberately ships no @types/node, and this file is the single
  ambient-declarations charter for exactly that surface. Change is purely additive (no
  existing declaration altered), unreachable from app code (typecheck confirms), and was
  flagged by the builder and verified additive-only by the tester. Ratified: AC 5 read for
  its enforceable intent — no app code touched — and the d.ts is test support, not app code.
  (2) **Deliverable 2's "PASS lines emitted in GATES array order" read as: the trio's PASS
  lines keep their GATES-relative order (lint, typecheck, secret-scan) once the trio
  settles, then test/smoke follow.** The literal full-array reading is self-contradictory
  with deliverable 1 (test sits at GATES index 2 but runs after the whole trio), so the
  trio-relative schedule is the only self-consistent reading; pinned by the pass scenario.
  Also recorded (tester note, non-semantic): gates-last.json's `gates` object key order is
  now run-schedule order (lint, typecheck, secret-scan, test, smoke) instead of GATES-array
  order because results are pushed per execution stage; every consumer reads
  treeHead/dirty/gates[name] by name and the new sandbox test pins set-membership via
  sorted keys — F-031's write-only-on-full-pass semantics are unchanged (verified on the
  real tree with byte-identical SHA256 on a failing run). Ratified by gv-pm
  (PM verdict, F-052).
