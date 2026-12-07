# Groundwork — design document

**Date:** 2026-11-29
**Status:** DRAFT — awaiting Joseph's approval
**Project:** Task management for the gardening & grounds team at a retirement village
**Built by:** an autonomous dev team adapted from the Learning Tool Dev Team process

---

## 1. Intent and the why

Requests from residents come through **Lumin** and are relayed by the property
manager (PM). Today, relayed requests and planned work live in no shared place:
staff don't always know what to do, requests aren't relayed accurately or at
all, and there's no record proving work was done.

**Groundwork** is a staff-only web app that becomes the system of record for
all gardening/grounds work: every request the PM relays from Lumin, every
recurring round (mowing, beds, irrigation), and every one-off job gets
captured once — quickly, from a phone, with a photo and a location — and flows
New → assigned/claimed → done, with before-and-after photo evidence the PM can
use to close the loop in Lumin.

Residents never touch the app. Lumin stays the resident-facing intake; the PM
manually enters requests (and closes them out in Lumin when done, citing the
app's before/after photos).

## 2. Goals

1. **Fast capture.** A staff member can log a task from their phone in under
   ~30 seconds: photo (auto-attached location), a sentence, a location
   (zone/villa or GPS pin). Capture must never require a desk.
2. **Nothing gets lost.** Every task is visible in team queues with owner and
   status. The PM can see, at a glance, all open resident-originated requests
   and how old they are.
3. **Right work, right eyes.** Work is tagged by team (gardening / lawn /
   irrigation / other) and by specialty. Unassigned tasks are claimable by
   anyone; the PM can assign directly. Nobody waits on a dispatch step unless
   the PM chooses to make one.
4. **Evidence.** Before/after photos, GPS, timestamps, and actor on every
   transition — enough to answer "was this done, when, and by whom" months
   later, and to show residents/management.
5. **Flexible scheduling.** Any job can be put on a repeating schedule with
   seasonal variation (e.g. mow zone 4 weekly in spring, monthly in winter).
   The PM owns schedules; team members can *propose* schedules that require PM
   approval before they take effect.
6. **Works in the field.** Offline capture with automatic sync when back in
   coverage; push notifications and email digests so work finds people.
7. **Full reporting.** Dashboards for the PM and management: overdue counts,
   work per zone/team, response times on resident requests, printable monthly
   summary.
8. **Built to spread.** Joseph intends to scale Groundwork to other villages
   over time. Phase 1 serves exactly one village, but the data model is
   village-scoped from the first migration (see §7.15) and photo/storage
   handling assumes a paid tier is eventually warranted.

## 3. Non-goals (phase 1)

- **No resident-facing screens or logins.** Residents stay in Lumin.
- **No Lumin integration** (no API/export ingestion). The relay is manual.
- **No non-gardening work** (maintenance, housekeeping). The data model tags
  teams generically so other teams can be added later without a rewrite, but
  phase 1 ships gardening/grounds only.
- **No native mobile apps.** The PWA must feel right on phones, but no app
  stores.

## 4. Anti-goals (what would make this a failure even if it "works")

- Capture that takes more taps than texting a colleague — staff will revert to
  informal channels and the app dies.
- Any flow that requires residents to use technology.
- A system where the PM is a mandatory relay point for task assignment (the
  claim model must let work move without them).
- Evidence gaps: a task can be marked done with no record of who/when/where.

## 5. Constraints

| Constraint | Decision/consequence |
|---|---|
| Cost | Free tiers: Supabase free tier + Vercel or Cloudflare Pages free hosting. If photo storage exceeds ~1 GB, ~$25/mo upgrade (flagged, not chosen). |
| Privacy | Village data policy **unknown** (open item). Design must support a **minimal-PII mode**: resident unit number + Lumin reference only, resident *name* an optional field that can be disabled. Staff display names are required (assignment/accountability) and assumed acceptable. |
| Devices | Staff have PCs + personal phones; **mixed iPhone/Android** — push must support both (home-screen install guidance for iPhone, where push requires the installed PWA on iOS 16.4+), and the app must remain fully usable without push. |
| Coverage | Unknown quality in the field (open item); offline queue + sync is therefore in scope regardless. |
| Volume | Unknown precisely; assume ~10–30 tasks/day early, photos 1–2 per task, with **client-side compression always** (photos resized/compressed on the phone before upload or offline queueing). Paid storage tier accepted as eventually necessary, especially with multi-village scaling. |
| Dev-team LLM budget | The dev team runs on the same free/cheap LLM tiers as the Learning Tool Dev Team. Token-discipline rules carry over (no image/PDF *reading* by agents; E2E asserts on DOM/metadata, not pixels). |
| Machine | Builds run on Joseph's Windows PC. The Learning Tool dev team's autostart/keep-awake setup already exists; this team runs alongside it. |

## 6. Approaches considered

### Platform
- **Web app (PWA)** — **CHOSEN.** Nothing to install; works on PCs and phones;
  camera and GPS are available to a web app over HTTPS; the offline queue is
  a solved problem (service worker + IndexedDB).
- Local desktop app (Electron, like the Learning Tool) — rejected: usable at
  one machine only; the whole point is phone capture in the field.
- Native iOS/Android apps — rejected: store friction, double the build/test
  surface for a ~20-person team.

### Hosting & data
- **Supabase (free tier) + free static hosting (Vercel or Cloudflare Pages)** —
  **CHOSEN.** Postgres + auth + photo storage + realtime in one service;
  dev/E2E run against a **local Supabase CLI instance** so overnight agent
  runs are free and never touch live data. Live deployment happens only via
  the approved-promotion path (§8).
- Self-hosted on village Wi-Fi — rejected: needs someone to tend it, HTTPS
  setup for camera/GPS, unreachable from home, and depends on one PC.
- Joseph creates the Supabase account/project once (~5 min); keys are stored
  outside the repo and never committed (secret-scan gate enforces).

### App technology
- **Vite + React + TypeScript, PWA, pnpm** — **CHOSEN.** Best agent-ecosystem
  support, big component/library ecosystem for maps and charts, service-worker
  offline story, and it matches the dev team's Playwright E2E machinery.
- Next.js — rejected: server machinery an offline-first SPA doesn't need.
- Vanilla JS — rejected: the map editor, offline queue, and dashboards outgrow
  it quickly.

### Build process
- **Full autonomous dev team, adapted from the existing Learning Tool Dev Team
  machinery** — **CHOSEN.** New agents (gv-planner, gv-builder, gv-tester,
  gv-pm, gv-optimizer), own repo + worktree on `devteam/*` branches, disk-backed
  orchestrator, feature queue with binding specs, gates
  (lint / typecheck / test / secret-scan / smoke), Playwright E2E harness, PM
  verdicts, morning review. Proven machinery; building it fresh would delay
  any app work by weeks.
- Inline (me playing all roles in-session) — rejected per Joseph's explicit
  choice of the full autonomous pipeline.

## 7. Product decisions (all made by Joseph)

1. **Scope:** gardening/grounds only. Lumin stays the resident-facing intake.
2. **Users:** staff only. Roles: **property manager** (oversees, assigns,
   schedules, closes the Lumin loop), **gardening team**, **lawn team**. Teams
   are cross-capable (gardeners mow when needed) — enforced by the claim model,
   not by permissions.
3. **Assignment model — hybrid:** every task carries a team tag and optional
   specialty tags (e.g. irrigation). Tagged tasks appear in that team's queue.
   Unassigned tasks in any queue are **claimable by anyone**; the PM can
   **assign** a named person at any time. Claimed/assigned tasks show owner.
4. **Lifecycle:** New → Assigned/Claimed → Done. (Optionally blocked, if it
   costs nothing — deferred to the planner.) Every transition records actor +
   timestamp.
5. **Photo + GPS:** photo and location captured **at creation** (the problem)
   and **at completion** (the proof). Completion photo encouraged but not
   blocking; the *record* of who marked it done is mandatory.
6. **Locations:** the PM or lead draws **zones and villas** as polygons/pins on
   a satellite basemap, tracing over an **overlay of the village's existing
   marked-up map (image/PDF)**. Zones are editable ongoing. Tasks are located
   by picking a zone/villa, tapping the map, or using device GPS — with the
   nearest zone **auto-suggested** from GPS.
7. **Resident data:** requester + unit number + **Lumin reference number**
   recorded on resident-originated tasks so the PM can filter open requests
   and reconcile with Lumin. Resident name is optional and can be disabled
   (minimal-PII mode) pending the village's data policy (open item §10).
8. **Scheduling:** every job can carry a repeating schedule. Schedules support
   seasonal variation (pattern per season/period, e.g. weekly in spring,
   monthly in winter) — exact expression (RRULE + seasonal overrides vs.
   custom) is a planner decision against this requirement. The PM creates and
   edits schedules; team members may **propose** schedules, which take effect
   only after PM approval. Generated tasks are visible ahead of time.
9. **Offline:** service-worker PWA with an offline outbox — task creation,
   photos, status changes queue locally and sync when connectivity returns.
   Conflict rule: last-writer-wins per field is NOT acceptable for status;
   planner specifies (recommend: append-only event log client→server, server
   reconciles).
10. **Notifications — all three layers:** (a) the app's home screen is a
    check-in surface ("my tasks" + team queues); (b) **web push** for
    assignment/claim-worthy new tasks (VAPID, free); (c) **email digests**
    (daily summary to the PM: open/overdue counts). Digests/push may be tuned
    per-user in settings.
11. **Reporting:** full dashboard — overdue counts, work per zone and per
    team over time, response times on resident-originated requests, and a
    **printable monthly summary** for management.
12. **Logins:** app-managed accounts (PM creates staff logins; email +
    password via Supabase Auth — all staff confirmed to have reachable email,
    which also carries password resets and digests). No Google sign-in.
    Designed for ~5–20 accounts per village.
13. **Deployment:** **auto-deploy on PM-agent approval.** When the dev team's
    PM approves a feature and the orchestrator's re-verified merge lands, the
    pipeline deploys the new build to the live URL (Vercel/Cloudflare deploy
    from `devteam/main`). Joseph reviews async each morning; any deployment
    is a single revert away (previous build is one click back).
    *(Note: this extends the Learning Tool rule "human promotes"; Joseph chose
    the riskier-but-hands-off option explicitly.)*
    **Migration policy (builder-check resolution, my call):** database schema
    migrations ship *inside* the gated deploy (Supabase CLI, linked to the
    hosted project via a token held outside the repo). Agents never touch the
    hosted project by hand — the deploy pipeline is the only path to it.
    Migrations are additive-first; a failed migration **halts** the deploy
    rather than half-applying, and the previous build keeps running against
    the previous-compatible schema.
14. **Name:** **Groundwork** (working title; changeable later without
    re-planning).
15. **Multi-village:** the schema is village-scoped from the first migration
    (every row carries a village/tenant key; accounts, zones, tasks, photos
    live under it). Phase 1 ships one village with no tenant-switching UI —
    the multi-tenant machinery (billing, per-village onboarding, subdomains)
    is deliberately deferred.
16. **Backups:** a **weekly automated export** of the full database and photo
    store to Joseph's PC and/or a cloud folder he chooses (scheduled job, not
    dependent on memory). Required because free-tier hosting keeps no
    automatic backups and this app is the system of record.
17. **Corrections:** **correct-forward, never delete.** Nothing is
    hard-deleted; mistakes are fixed by follow-up events (wrong zone corrected,
    bad photo replaced) that keep the prior history visible. Resident names
    can be retroactively blanked (field-level redaction) if the village data
    policy ever requires it. This is a hard constraint on the event-log design.

## 8. Build order — strict bottom-up (Joseph's choice)

| Milestone | Ships | Notes |
|---|---|---|
| **M0 — Dev team scaffolding** | Repo, gv-* agents, orchestrator (adapted), gates, worktree, E2E harness driving the PWA, **local Supabase CLI** for dev/test, deploy pipeline wired (no app yet) | Nothing user-visible; this is the machinery |
| **M1 — Accounts & setup** | App-managed logins, staff accounts, PM role, empty shell app on HTTPS with phone-usable chrome | First thing usable at all |
| **M2 — Quick capture** | Phone capture flow: task + photo + GPS/free-pin + text; resident-request fields (unit, Lumin ref) optional at capture | The daily pain point |
| **M3 — Task board** | Queues by team/specialty, claim & assign, New→assigned→done, history/evidence record | Work becomes visible and movable |
| **M4 — Offline sync** | Service worker + outbox; field capture works without coverage | Capture was already phone-first; this hardens it |
| **M5 — Map & zones** | Satellite basemap, image/PDF overlay tracing, zone/villa drawing (editable), task→zone assignment, GPS auto-suggest | Heaviest UI; after the core loop works |
| **M6 — Scheduling** | Flexible seasonal recurring schedules, PM approval flow for member proposals, generated tasks visible ahead | |
| **M7 — Notifications** | Web push + email digests + per-user settings | |
| **M8 — Reporting** | Dashboard, response-time metrics, printable monthly summary | |

Each milestone ends with a PM stage-review, a manual testing guide
(`docs/testing/<milestone>.md`), and a dated amendment record for any open
product decisions — same discipline as the Learning Tool Dev Team.

**Human setup steps (milestone entry criteria — the team never stalls waiting
on these):** Joseph creates the **Supabase account/project** and the
**hosting account (Vercel or Cloudflare)** before M0 completes; the
**email-sending provider account** (e.g. Resend, with a verified sending
domain) before M7 starts; the **map overlay file** before M5 starts. All
credentials live outside the repo and are never committed (secret-scan gate
enforces).

## 9. Dev team design (adapted from Learning Tool Dev Team)

- **Repo:** this project directory becomes the app repo (git init; currently
  not a repo). Dev-team workspace (`queue.json`, specs, reports), orchestrator
  scripts, agents, and E2E harness live in a `devteam/` area mirroring the
  Learning Tool layout. All agent work in a **worktree** on `devteam/main`;
  the human's checkout is never touched.
- **Machinery source (builder-check resolution):** the Learning Tool Dev Team
  lives at `C:\Users\Joseph\Documents\Projects\learning tool dev team` in a
  separate, config-driven repo (orchestrator `scripts/run.mjs`, agent
  templates in `scripts/lib/prompts.mjs`, Playwright harness in `e2e/`) —
  designed to be parameterized by paths, gates, and agent names, so it can be
  copied and adapted here without touching the Learning Tool project.
- **Agents:** gv-planner (queue + binding specs), gv-builder (feature branches
  + gates + build report), gv-tester (adversarial: checks + bounded RST-style
  exploratory probe with SFDIPOT/FEW HICCUPPS + honest coverage reporting),
  gv-pm (APPROVE/REJECT/ESCALATE + stage gates), gv-optimizer (periodic,
  evidence-backed proposals). Token-discipline and no-image-reading rules
  carry over **unchanged** — E2E asserts on DOM text/a11y and uploaded-file
  metadata, never pixels; screenshots remain human-only artifacts on disk.
- **Gates:** `pnpm lint | typecheck | test | secret-scan | smoke` (adapted from
  the Learning Tool set), plus the Playwright E2E suite against the local
  Supabase + built PWA.
- **Merge & deploy:** orchestrator re-runs every gate itself, merges
  `--no-ff` to `devteam/main` on PM APPROVE, then triggers deployment to the
  live URL. Deployment credentials live outside the repo.
- **Rhythm:** unattended runs (run.cmd / once.cmd / dashboard, as today);
  Joseph reads the morning review, accepts or HALT-resumes. Supabase account
  creation and any hosted-project migration are **human setup steps** (the
  dev team never touches the hosted project directly; schema migrations ship
  through deploy tooling).

## 10. Open items ( blockers to resolve, not decisions made )

1. **Village data policy** — Joseph will ask. Until then, minimal-PII mode is
   the shipped default: unit number + Lumin ref, resident name optional/off.
   Names are retroactively redactable if the policy later forbids them (§7.17).
2. **The village's existing map file** — Joseph will supply the image/PDF for
   overlay tracing (needed before M5 starts, not before).
3. **Field mobile coverage** — Joseph will note where coverage is bad; M4's
   sync design gets tuned to it.
4. **Exact hosting choice (Vercel vs Cloudflare Pages)** — planner's call at
   M0, based on deploy-from-CLI support; both fit the free-tier constraint.
5. **Scale-out timing** — which villages, and when, is deliberately unknown;
   the only commitment is the village-scoped schema (§7.15).

## 11. Left to the planner/builder (not decided here)

- Database schema (village-scoped per §7.15), event-log shape for offline
  sync and correct-forward corrections (§7.17), exact schedule expression
  (RRULE + seasonal overrides recommended).
- Visual design language (must be large-text, high-contrast, glove/tap
  friendly for outdoor use; utilitarian house style is a reasonable default).
- Component/library choices for maps (e.g. Leaflet + satellite tiles) and
  charts, within the tech constraints in §6.
- The backlog detail of every milestone (the gv-planner's job, from §8).

## Amendment record

- **2026-11-30** — (a) Docker-free substitution for local Supabase CLI (see
  M0 plan Amendment 2026-11-29). (b) run.mjs LT-reference cleanup sanctioned
  after Task 2 review: the copied orchestrator's Learning-Tool-specific
  references (verify-spec build-plan path, header provenance, "learner"
  wording, LT_-prefixed env vars) replaced with Groundwork equivalents —
  text only, no behavior changes. (c) Tester/PM prompt adaptations (oracle
  re-anchoring to design doc §1–§2, RST pointer moved to §9, PM risk checklist
  rewritten to Groundwork values) recorded as diverging from the M0 plan's
  literal "unchanged except" clause, per Task 2 review. (d) Data-layer
  abstraction decision (F-001, resolving the open question left by M0 plan
  Amendment 2026-11-29): all app data/auth access goes through one typed
  seam (`GroundworkData` / auth methods) with two implementations — a
  deterministic stub (default when Supabase env config is absent; used by
  vitest and the E2E harness) and a Supabase-backed adapter selected only
  when `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` are present (keys
  stay outside the repo; secret-scan enforces).
- **2026-11-30** — (F-003 rework, PM review) Authorization-source refinement
  on the Supabase path: `app_metadata.role` is the authoritative role source
  and the only thing the create-staff edge function authorizes against
  (admin-only writes; any caller without it is denied), and
  `user_metadata.role` is display-only. Supabase lets any signed-in user
  edit their own user_metadata (self-service profile update), so F-002's
  implicit user_metadata role storage would let a staff member self-grant
  the property-manager role. The create-staff function writes the role of
  PM-created accounts into app_metadata (user_metadata keeps display data),
  and the client's session mapping reads the same source; the
  user_metadata fallback remains for accounts created by hand in the
  Supabase dashboard. Human setup consequence: the hosted property-manager
  account must be provisioned with `app_metadata.role = 'property-manager'`
  before the Supabase provider goes live.
- **2026-11-30** — (F-006, M1 stage checkpoint) The M1 PM stage review
  PASSED (`nextStageOk: true` in `devteam/workspace/features/pm-verdict.json`).
  Stage-review decisions carried into the standing documents: (a) the
  minimal router's hash-prefix matching (`'#/' + route` via `startsWith`)
  is superseded in M2 by an exact-match route table (F-008) — carried over
  from the F-004 verdict. (b) The deploy-enablement/HTTPS items stay on the
  deploy list; no scope drift into M2 — hosting credentials remain a human
  setup step (§8). (c) The Supabase adapter's live network path is verified
  at verify-features passes and manual passes only, with credentials
  supplied at runtime — never by routine gates and never committed
  (accepted from proposal PROP-5-supabase-live-path-coverage; credentials
  are human-gated). (d) Working-agreement amendment (accepted from proposal
  PROP-2-selective-gates-in-dev-loop): during build/test iteration, run
  only the gates the change can affect (default `typecheck` + `test` for
  src edits; `lint` for config/format-only edits). Before proposing any
  commit, and at every verify/PM/stage boundary, all five gates (`lint
  typecheck test secret-scan smoke`) remain mandatory — this de-duplicates
  the loop only; the "gates before proposals" guarantee is unchanged.
- **2026-11-30** — (F-009, recorded at the tester verification pass; the
  F-009 build report cited this entry but it was missing from the record)
  The §7.5 photo-at-creation rule is implemented on the M2 capture screen as
  *submit stays disabled until at least one photo is attached*; the data seam
  deliberately still accepts photo-less tasks so non-capture writers (none in
  M2) and future flows keep working — the requirement lives at the UI, per
  the F-009 spec deliverable 2. Client-side compression always runs on-device
  at file-select time (§6 Volume row), before any seam call.
- **2026-11-30** — (F-010) M2's "GPS/free-pin" (§8) is interpreted,
  smallest-change, as **device GPS auto-capture plus a freeform manual
  location note** on the capture screen: a "Use my location" control reads
  one fix into a visible text readout (coordinates as DOM text, never a
  map), any failure shows guidance without blocking submit, and a freeform
  "Where is it?" note is always available. Map-tap pin-dropping,
  zone/villa assignment, and GPS→zone auto-suggest remain M5 (§7.6, §8).
  Recorded here rather than silently narrowing the §8 milestone deliverable.
- **2026-12-01** — (F-016, M2 stage checkpoint) The five M2 PM dispositions
  (source of record: `devteam/workspace/features/F-012/pm-verdict.json`,
  2026-12-01) are recorded here so nothing moves silently: (a) Draft
  preservation on a mid-capture route change: the recorded M2 behavior is
  kept (an unsent description/photo resets when the route changes); full
  draft preservation is deferred as a future product decision, guarded by
  the F-012 unit test — §2's "nothing gets lost" concerns the capture→task
  record, and the refused submit provably preserves text and photo. (b) The
  capture geo success readout a11y fix (`role="status"` on the
  `capture-geo-readout`, to match the error readout) is re-targeted to the
  M3 entry feature F-017, bundled with its 360px overflow check. (c) The
  m1.md step-3 refresh (F-011 amendment A), the m2.md stub-reload sentence
  (F-011 amendment B), and the `src/docs.test.ts` guard updates are
  discharged by F-016 — plus one further m1.md fix flagged here as an
  amendment: step 7's "only Home" nav tail is updated to "Home and
  Capture" because capture is staff-wide since F-008 (§7.5), which would
  otherwise contradict the refreshed step 3. (d) The slow-GPS real-timeout
  E2E is accepted as a noted M2 coverage gap (the path is unit-mocked
  only). (e) Real-phone camera/GPS over HTTPS and 360px field ergonomics
  remain Joseph's async field pass per `docs/testing/m2.md`'s
  human-must-check (§7.13) — routine, not a blocker.
- **2026-12-01** — (F-016, accepted from proposal PROP-5, folded into this
  feature) Working-agreement convention: AGENTS.md "Current state" carries
  a dated stamp and is updated before the milestone stage-review verdict
  is written — closing the stale-state divergence found at this checkpoint
  (the section still named M2 as next after F-013..F-015 had merged).
- **2026-12-01** — (F-018 rework) Spec correction: the F-018 spec's
  "Preferred" deliverable names `--no-warnings=ExperimentalWarning` as the
  filtered suppression form, but no filtered form of `--no-warnings` exists
  (Node docs: `--no-warnings` "Silence[s] all process warnings (including
  deprecations)"; a `=TYPE` value is silently ignored, blanket-silencing the
  whole process-warning channel). The documented filtered form is
  `--disable-warning=code-or-type` (Node CLI docs, added in v21.3.0 — the
  same version the spec cites). The spec's intent ("scoped to this warning
  class only", "Do NOT blanket-silence all warnings") is unchanged and
  remains the acceptance bar; F-018 is implemented with
  `--disable-warning=ExperimentalWarning`. Recorded here so the spec's
  literal flag name is not silently rewritten in repo history.
- **2026-12-01** — (F-018, PM) Tester verification guards under `src/**`:
  F-018's AC4 ("nothing under `src/**`") is amended to permit test-support
  files added by the feature's verification pass — `src/test-warning-config.test.ts`
  (5 guard tests pinning the suppression semantics against the real config) and
  `src/node-builtins.d.ts` (ambient `node:child_process` typings for those
  tests). AC4's intent — no application code, no gate/E2E changes — is
  unaffected: no product file changed, E2E stayed green (19 scenarios, 206
  checks). This follows the established F-015 follow-up pattern (tester
  guard-test support files on infra features).
- **2026-12-01** — (F-021, M3 data model) Planner decisions D1–D4 recorded
  per the F-021 spec so nothing moves silently: **(D1)** §7.4's optional
  "blocked" status is deferred — M3's lifecycle stays New →
  Assigned/Claimed → Done (statuses "new" | "assigned" | "done", with
  claimed and assigned sharing "assigned"), revisit on field evidence.
  **(D2)** Completion permission: the task's owner (claimer or assignee) or
  the PM may mark a task done; the completed event records the actor, which
  is §7.5's mandatory who-marked-done record. Completion photos obey the
  capture rules (allowlist, max 2) and stay optional. **(D3)** Release + tag
  corrections: the current owner (or the PM) may release an owned task back
  to New via a recorded released event, and team/specialty tags may be
  corrected post-capture only by the PM via a recorded tagged event (§7.2:
  the PM oversees assignment) — legal at any lifecycle stage (§7.17
  correct-forward). **(D4)** Tasks captured without a team tag surface in an
  "Untagged" queue claimable by anyone (the smallest consistent extension
  of §7.3, which defines queue behavior for tagged tasks only), and queues
  list oldest-unfinished-first with done tasks excluded from default views
  (still reachable via includeDone / task detail). All transitions and these
  permission rules are enforced at the data seam; events are append-only
  ({ id, taskId, type, actorId, at, payload }, §7.17) shaped for M4's
  offline outbox to reuse (§7.9).
- **2026-12-01** — (F-026, M3 stage checkpoint) The five M3 PM dispositions
  (source of record:
  `devteam/workspace/features/F-024/pm-verdict.json`, 2026-12-01, APPROVE,
  `nextStageOk: true`) are recorded here so nothing moves silently: (a) The
  mixed-case assignee gap (P1 — `assignTask` stored the assignee verbatim in
  both adapters, so a mixed-case id would break the assignee's own owner
  rights) was accepted as pinned — the conservative default, untriggerable
  by any M3 UI path (seeds and account creation are lowercase; the picker
  passes canonical emails), with the PM fallback preserving the §7.5 record
  and the §7.17 correct-forward — and then closed the same day by the
  mandated rider F-025 (lowercase assignee normalization in both adapters +
  unpin the two KNOWN GAP pins), which merged before this checkpoint. (b)
  The P2 disposition-chain drop (F-021's pm-verdict mandated exactly that
  fix as an F-022 rider "so it lands before any assign UI exists", and the
  rider never reached F-022 — the assign UI shipped without it and no F-022
  verdict mentions it) is recorded as a process lesson: riders mandated in
  PM verdicts are queued by the next planner turn and tracked in
  `queue.json` until merged (F-025 was queued and merged this way). (c) P3
  (mixed actor-name style for non-PM viewers) and P4/P5 are accepted as
  optional polish / standing risks per prior verdicts — no action. (d) The
  AGENTS.md "Current state" stamp-before-stage-review-verdict convention
  (the PROP-5 line, 2026-12-01 amendment above) was applied for M3 as well:
  the stamp (this checkpoint's commit) was written ahead of the
  stage-review verdict on this checkpoint, while the F-024 verify verdict —
  already written by then, per its own note (4) — had confirmed the state
  the stamp records (`nextStageOk: true`). (e) Joseph's standing async item
  per `docs/testing/m3.md`'s human-must-check (§7.13): the real-phone HTTPS
  field pass (camera/GPS/360px ergonomics) — routine, not a blocker.
- **2026-12-03** — (F-040, M4 stage checkpoint) The five M4 PM dispositions
  (source of record:
  `devteam/workspace/features/F-038/pm-verdict.json`, 2026-12-02, APPROVE,
  `nextStageOk: true`) are recorded here so nothing moves silently: (a) The
  SyncStatus.test.tsx flake the F-038 verification surfaced (two tests race
  the component's async initial outbox read) is dispositioned as a test-side
  race, not a product defect, and was closed by the mandated rider F-039
  (explicit timeouts on the settled-count waitFors + race-guard suite) —
  both recorded. (b) The AGENTS.md 2026-12-03 F-037 amendment entry
  correction: the entry read "pending gv-pm review" although F-037's PM
  verdict had accepted the deviation — discharged by this feature
  (deliverable 4), with `src/docs.test.ts` updated in the same commit
  (F-037 note N-2). (c) F-037 note N-3: the F-037/F-038 probe scenarios
  live on the e2e repo's branch, not its master — merge at merge time
  (orchestrator mechanics; recorded, no team action in this feature). (d)
  The F-038 tester session's 3.5M-input-token note is a standing optimizer
  item — no action here. (e) Joseph's standing async item: the real-phone
  airplane-mode field pass per `docs/testing/m4.md`'s human-must-check
  (§7.13) — routine, not a blocker.
- **2026-12-03** — (F-040, accepted from proposal PROP-27) Coverage
  enforcement decision (planner call, conservative default): the
  `coverage` script stays **advisory** — it is NOT wired into the five
  gates (measured gate-cost rationale: a coverage run is a full `vitest
  run` plus instrumentation added to every gate invocation; the F-036
  decision 3 precedent applies — "floor kept, red-but-advisory"). F-015's
  "95%-lines baseline" claim is restated with its actual enforcement
  status: the 95%-lines threshold exists in the Vitest coverage config,
  but no gate runs coverage, so the baseline is advisory-only, not
  gate-enforced. The baseline is re-checked at **every milestone
  verification pass** (generalizing F-038's checklist item 4 into the
  standing verify convention). Recorded: the script measured RED at HEAD
  77ae823 on 2026-12-03 (92.62% lines < 95%); F-042 is queued to restore
  green.
- **2026-12-03** — (F-042) Measured gate-cost evidence for the standing
  coverage-enforcement decision (the F-040/PROP-27 entry above; decision
  unchanged — `coverage` stays advisory, out of the five gates): the added
  duration of running the suite WITH `--coverage` versus plain was measured
  twice on the dev machine (2026-12-03): sample 1 — 28.7s plain vs 30.0s
  with coverage (+1.3s, +4.5%); sample 2 — 31.1s plain vs 40.9s with
  coverage (+9.7s, +31%). The cost is real but too noisy on the shared
  dev machine to certify as "small" with single samples, so the
  conservative default (b) stands: coverage remains re-checked at every
  milestone verification pass, now backed by F-042's restored floors
  (95 lines global, 90 branches / 90 functions, per-glob lines floors
  `src/**` 95 and `src/data/**` 90 in `vite.config.ts`; measured at
  95.69% lines / 91.22% branches / 95.79% functions post-F-042). Nothing
  about the decision moved silently; this entry only adds the measured
  numbers the F-042 spec (deliverable 6) asked to be recorded.
- **2026-12-03** — (F-045 rework) Test-gate reliability: vitest's default
  `testTimeout` (5000ms) is raised to **15000ms** in `vite.config.ts`. The
  orchestrator's independent post-verdict gate run failed the `test` gate
  (exit non-zero, no vitest summary in output), and the failure was
  reproduced and diagnosed: the miss-guard suite's stub-seam async tests
  carry no real I/O (every seam is an injected synchronous stub), yet under
  49-file parallel fork load a starved worker can exceed the 5000ms
  wall-clock budget — observed live at 5094ms in
  `devteam/scripts/run-verdict-nudge-miss-guard.test.mjs` ("Test timed out
  in 5000ms", 1 failed | 728 passed), the same family the F-045 tester had
  already flagged flaking under parallel *coverage* workers (five
  timing-sensitive suites, each green serially). The fix applies the
  mechanism vitest's own timeout-failure message names
  (`testTimeout` in the vitest config, not a package.json script or
  gate-runner change), protects all timing-sensitive suites rather than
  whack-a-mole patching one file, leaves a genuinely hung test failing (the
  15s ceiling still fires), and changes no assertion anywhere. Recorded here
  rather than in AGENTS.md because AGENTS.md carries the F-045 PM
  ratification entry that is deliberately uncommitted (PM orchestration
  note, 2026-12-03: docs-only commit on devteam/main after the F-045 merge,
  per the 33af71a precedent) and must not be swept into this feature's
  commit. The orchestrator's summary-less failure mode (worker starvation
  while another agent's E2E/coverage run held the machine) is scheduling
  exposure, not a code defect: gates are spawnSync-serial, and the fix
  within this feature's remit is the timeout headroom above; the queued
  infra recommendation (serial/advisory-coverage `--maxWorkers=1` or a
  retry, PM verdict 2026-12-03) stands for the coverage run.
- **2026-12-03 — F-047 (M5 overlay tracing is image-only): PNG/JPEG/WebP
  overlays; PDF support deferred.** §7.6 says the PM "draws zones and villas
  over an image or PDF of the village map" and §10.2 lists the marked-up
  map file as an open input; M5's delivered mechanism accepts image files
  only (png/jpg/webp, `OVERLAY_MIME_ALLOWLIST`) and refuses everything else
  — including a `.pdf` selection — with the visible image-only message
  ("Overlays support PNG, JPEG, or WebP images only (PDF is not supported
  yet)"). PDF support is deferred: it needs a rasterizing dependency (a
  page-image step before upload) that does not belong in an M5 incremental
  feature, and §7.6's "image/PDF" is narrowed for M5 to image-only. The
  refusal is deliberately informative (deliverable 6), not silent.
  Revisit when the village's actual map file is known — if it is PDF-only,
  rasterization-on-upload becomes its own feature. Flagged by gv-builder
  (F-047 build report, deliverable 5); RATIFIED 2026-12-04 — see
  features/F-047/pm-verdict.json. (This entry's em-dashes and section signs
  were mojibake-corrupted; fixed 2026-12-04 at the M5 stage checkpoint, F-053.)
- **2026-12-04 — (F-050, M5 stage review) M5 stage checkpoint:** stage review
  PASSED — the verification pass ran the complete AC walk for F-045..F-048,
  closed its one real gap with a committed test, and recorded all five gates
  green plus E2E 52 scenarios / 524 checks / 0 failed after the last code
  edit; `nextStageOk: true`. M5 shipped the zones seam + RLS (migration 0004,
  no delete policy per §7.17), the map screen with the Esri attribution,
  overlay tracing (image-only per the F-047 ratification above), and
  task→zone assignment; the manual guide is docs/testing/m5.md; the async
  field pass (m5.md human-must-check items 1–5) stays Joseph's routine §7.13
  review. §8's stage-review obligation is met; next milestone M6
  (Scheduling), queued F-062..F-066. Source: features/F-050/pm-verdict.json.
- **2026-12-04 — (F-045, M5 zones seam) design-doc-relevant gv-pm
  ratifications transcribed:** zone drawing is PM-only (§7.6; no lead-role
  gate — §7.2's roles stand as designed); zones are online-managed (§7.9's
  offline operations exclude zone CRUD — offline zone operations refuse up
  front and none ride the outbox); zones RLS migration 0004 follows the
  0001/0002 pattern with deliberately no delete policy (§7.17
  correct-forward); retired zones stay editable. Source: features/F-045/.
- **2026-12-05 — (F-066, M6 stage review) M6 stage checkpoint:** stage review
  PASSED — `nextStageOk: true`. Four M6 ratifications transcribed:
  (1) the schedule-field model is planner-proposed (F-062, test-pinned as
  shipped); (2) the 4-week ahead-horizon default is RATIFIED (resolves
  F-063's SCHEDULED flag; surfaced in the DOM, boundary-tested);
  (3) PM self-approval of member proposals is allowed but audited (F-064
  conservative default, stub-pinned); (4) generation idempotence keys
  strictly on `(scheduleId, runId)` on both adapters — a future caller
  omitting `runId` would re-create occurrences; unreachable from the
  shipped UI (`auto-<schedule.id>` always passed); recorded for M7/M8
  implementers. The residual concurrent-decider race remains the known M6
  stage-review item (F-064 rework; the seam refuses rather than overwrites
  — no data loss). Source: features/F-066/pm-verdict.json.
- **2026-12-06 — (F-069, PROP-47 + PROP-48) tokenLog/session instrumentation:** the per-turn record gains an append-only
  sidecar `state/tokenLog.jsonl` (one self-contained JSON line per turn, incl. the new `sessionContinuity` field); state.json's capped tokenLog stays the display window and legacy states roll up unbroken (F-032's canonical-source naming stands), and the `sessions[key]` phase-start fallback is removed — a phase starts fresh. Source: features/F-069/.
