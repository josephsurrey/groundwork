# M0 — Dev Team Scaffolding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the autonomous dev team for Groundwork: app repo with a gate-passing baseline shell, adapted gv-* agent team + orchestrator, Playwright E2E harness, worktree, mirrored dashboard, and a seeded queue — then start the team on Milestone 1.

**Architecture:** Copy and re-point the config-driven Learning Tool Dev Team machinery (`C:\Users\Joseph\Documents\Projects\learning tool dev team`) into `Gardening Management\devteam\`. The app is a Vite + React + TS PWA in the repo root; agents work in a git worktree on `devteam/*` branches; the orchestrator merges on PM APPROVE and has a wired-but-disabled deploy hook (hosting accounts do not exist yet). Dev/E2E use no Docker: the E2E harness serves the built app and stubs any backend endpoints the shell needs.

**Tech Stack:** Node 26, pnpm, Vite + React + TypeScript, Vitest, ESLint, Playwright (chromium), plain Node orchestrator scripts.

**Spec:** `docs/superpowers/specs/2026-11-29-groundwork-design.md` (esp. §8 M0 row, §9)

**Amendment 2026-11-29 (deviation from design §6/§9):** Docker is not installed on this machine, so the "local Supabase CLI for dev/test" item is substituted: dev/E2E run against a stubbed backend surface (the Learning Tool's local-mock-server pattern). The app's real data layer (M1+) is built against Supabase as designed; how much of the local test surface emulates Supabase vs. abstracts the data layer is the gv-planner's first design decision in M1. This amendment must be recorded in the design doc's amendment record as part of Task 7.

## Global Constraints

- Windows; PowerShell blocks `.ps1` shims — always run node/npm/pnpm via `cmd /c "pnpm <script>"`.
- Gate names and behavior are fixed by `scripts/lib/gates.mjs` (copied verbatim): `lint`, `typecheck`, `test`, `secret-scan`, `smoke`; `test` output must contain a vitest summary line (`Tests  N passed`); `smoke` output must contain a line `SMOKE:{"ok":true,"checks":...}`.
- LLM agents are text-only: agents must never read image/PDF files; E2E asserts on DOM text/a11y only.
- No secrets in the repo (`secret-scan` gate enforces; Supabase/hosting keys stay outside).
- Agents work ONLY in the worktree on `devteam/*` branches; the human checkout is never touched.
- Dashboard serves on **127.0.0.1:7790** (7788 is taken by the Learning Tool dashboard; 7789 by the Business Team dashboard) [(amended 2026-11-30: was 7789, Business Team collision)].
- Model config: `dahl/zai-org/GLM-5.3-Flash` default (free tier); token-discipline rules carry over.
- No Docker on this machine — nothing in M0 may require Docker.

## Review Focus

1. **Smoke gate lying** — `smoke` must actually start the built app and fail if it doesn't respond; expected: gate exits non-zero when the server is broken. Test in Task 1 Step 6.
2. **Orchestrator touching the human checkout** — all paths come from `devteam/config.json`; expected: `--status` after setup shows tree/worktree paths under `devteam\`, never the checkout root. Test in Task 2 Step 5.
3. **E2E never asserting pixels** — scenario asserts DOM text only; expected: scenario passes with `--assert-text` style selectors, no screenshot comparisons. Review in Task 5.
4. **Queue seeded with an M1 feature the planner can actually spec** — F-001 must reference the design doc, not invent product decisions. Review in Task 7.
5. **Deploy hook disabled but real** — with `deploy.enabled: false` the merge path logs `deploy skipped (disabled)` and completes; with it true and no credentials it HALTs, never silently deploys. Test in Task 2 Step 6.

---

### Task 1: Repo init + baseline app shell + gates

**Files:**
- Create: `.gitignore`, `package.json`, `index.html`, `vite.config.ts`, `tsconfig.json`, `src/main.tsx`, `src/App.tsx`, `src/App.test.tsx`, `public/manifest.webmanifest`, `scripts/gate-smoke.mjs`, `scripts/gate-secret-scan.mjs`, `AGENTS.md`, `eslint.config.js`
- Create: `docs/superpowers/plans/` (this plan), `docs/testing/` (empty dir note)

**Interfaces:**
- Produces: pnpm scripts `lint`, `typecheck`, `test`, `secret-scan`, `smoke`, `build`, `preview` at repo root — the orchestrator's gates call exactly these names. Smoke prints `SMOKE:{"ok":true,...}` on success.
- Produces: `AGENTS.md` with sections "Current state" (empty shell, M0 in progress) and "Working agreement" (no invented studies; dated amendments; utilitarian design language; text-only agents).

- [ ] **Step 1:** `git init` in `C:\Users\Joseph\Documents\Projects\Gardening Management`; add `.gitignore` (node_modules, dist, devteam/state, devteam/worktree, *.local).
- [ ] **Step 2:** Scaffold the shell by hand (not `npm create vite`): React 18 + TS + Vite, `App.tsx` renders `<main data-testid="app-shell">Groundwork</main>`; PWA manifest with app name "Groundwork"; register nothing offline-related yet (M4).
- [ ] **Step 3:** Gates: `lint` = eslint; `typecheck` = `tsc --noEmit`; `test` = `vitest run` (one test: shell renders "Groundwork"); `secret-scan` = `node scripts/gate-secret-scan.mjs` (reject files containing `sk-`, `dahl_`, `supabase_service`, `-----BEGIN` patterns outside .gitignore'd paths); `smoke` = `node scripts/gate-smoke.mjs` → `pnpm build`, then `vite preview` on a free port, fetch `/`, require 200 + the string `Groundwork`, print `SMOKE:{...}`, kill server.
- [ ] **Step 4:** Install with `cmd /c pnpm install`. Run all five gates via `cmd /c pnpm lint` etc. Expected: all pass.
- [ ] **Step 5:** Break-check the smoke gate: temporarily rename `index.html`'s root div, run `cmd /c pnpm smoke`, expect non-zero + `ok:false`. Revert.
- [ ] **Step 6:** Commit: `feat: baseline PWA shell with dev-team gates`.

### Task 2: Dev-team workspace + adapted orchestrator

**Files:**
- Create: `devteam/config.json`, `devteam/scripts/` (copied: `run.mjs`, `lib/*.mjs`, `install-agents.mjs`, `setup-worktree.mjs`, `clean-stale-state.mjs`, `keep-awake.ps1`), `devteam/run.cmd`, `devteam/once.cmd`, `devteam/dashboard.cmd`
- Modify (copied files): `scripts/lib/prompts.mjs`, `scripts/run.mjs` (deploy hook only)

**Interfaces:**
- Consumes: Task 1's gate script names (unchanged), Task 1's repo path.
- Produces: `devteam/config.json` with `repo` = checkout root, `devteam` = `...\Gardening Management\devteam`, `tree` = `devteam\worktree`, `workspace`, `state`; agents named `gv-*`; `deploy: { enabled: false }` block.

- [ ] **Step 1:** Copy `scripts/`, `run.cmd`, `once.cmd`, `dashboard.cmd` from the Learning Tool Dev Team; copy `e2e/` structure is Task 5 — skip here. Copy `dashboard/` in Task 6 only.
- [ ] **Step 2:** Write `devteam/config.json` mirroring the Learning Tool's shape with new paths and agent names `gv-planner` / `gv-builder` / `gv-tester` / `gv-pm` / `gv-optimizer`; keep `e2e.enabled: true`, `pushRemote: false`, `verifyGatesOnApprove: true`, `e2eOnApprove: true`; add `"deploy": { "enabled": false }`.
- [ ] **Step 3:** Adapt `scripts/lib/prompts.mjs`: replace Learning-Tool references with Groundwork ones — planner context = worktree `AGENTS.md` + `docs/superpowers/specs/2026-11-29-groundwork-design.md` (§8 is the milestone/build plan); builder/tester/PM text unchanged except project name, gate names (same), and the milestone-checkpoint paragraph (design doc §8 table replaces `docs/phase-3-build-plan.md`). Keep the no-image rule and token-discipline blocks verbatim.
- [ ] **Step 4:** Add the deploy hook to `scripts/run.mjs`: after the existing "merge on APPROVE" site, if `config.deploy?.enabled` is true, run `config.deploy.command` (spawn, 10-min timeout, non-zero → HALT with reason `deploy-failed`); if false/absent, log `deploy skipped (disabled)` and continue. No other run.mjs changes.
- [ ] **Step 5:** `node devteam\scripts\run.mjs --status` (from repo root). Expected: initializes state under `devteam\state`, prints empty/parked status, no crash, no path pointing outside `devteam\`.
- [ ] **Step 6:** Break-check deploy hook: temporarily set `deploy.enabled: true` with a command that exits 1 and simulate an approve path via a unit-style harness script in `devteam/scripts/` (small `test-deploy-hook.mjs` calling the exported/newly-added `runDeployStep(config)`); expect HALT reason `deploy-failed`. Then set `enabled: false` and expect `deploy skipped (disabled)`. Delete nothing — keep the test script.
- [ ] **Step 7:** Commit (in the main repo, devteam dir is committed — state/ and worktree/ are gitignored).

### Task 3: gv-* agents written + installed

**Files:**
- Create: `devteam/agents/gv-planner.md`, `gv-builder.md`, `gv-tester.md`, `gv-pm.md`, `gv-optimizer.md`
- Modify: `devteam/scripts/install-agents.mjs` (install the gv-* set; remove lt-* references)
- Installed to: `%USERPROFILE%\.config\opencode\agents\gv-*.md`

**Interfaces:**
- Consumes: Task 2's config agent names (must match file stems exactly).
- Produces: five global agent definitions.

- [ ] **Step 1:** Copy each `lt-*.md` from the Learning Tool repo's `agents/` dir; rename role strings (PLANNER→gv-planner etc.), replace project references: Learning Tool → Groundwork; phase docs → design doc §8; Electron app → PWA (`vite preview` + chromium); keep safety rules (no push, no images, worktree-only, gates, token discipline) verbatim.
- [ ] **Step 2:** Tester agent: keep the RST checking/testing structure and the E2E-scenario-ownership rule (scenarios dir is the tester's to extend; harness lives in `devteam\e2e\`).
- [ ] **Step 3:** Update `install-agents.mjs` to install the five gv-*.md files; run `node devteam\scripts\install-agents.mjs`. Expected: five files appear in `~\.config\opencode\agents\`.
- [ ] **Step 4:** Commit.

### Task 4: Worktree setup

**Files:**
- Create (via script): `devteam/worktree/` — git worktree on branch `devteam/main`

- [ ] **Step 1:** Adapt `setup-worktree.mjs` only if needed for paths (it is config-driven); run `node devteam\scripts\setup-worktree.mjs`. Expected: `devteam\worktree` exists on branch `devteam/main` containing the full app.
- [ ] **Step 2:** In the worktree, run `cmd /c pnpm install` and the full gate set — expected all pass (proves the team's first build session can run gates).
- [ ] **Step 3:** No commit needed in the checkout (worktree branch already == main).

### Task 5: E2E harness adapted (web app)

**Files:**
- Create: `devteam/e2e/package.json` (dependency: playwright), `devteam/e2e/run.mjs` (adapted), `devteam/e2e/scenarios/first-launch.mjs`, `devteam/e2e/README.md`
- Reuse: the Learning Tool harness's report format (`state/e2e-latest.json`)

**Interfaces:**
- Consumes: built app from the worktree (`pnpm build` output served via `vite preview` or the harness's own static server).
- Produces: `node e2e/run.mjs --tree "<tree>" [--keep-data]` exits 0 when all scenarios pass; writes `state\e2e-latest.json` with per-scenario results + DOM-text assertions; saves screenshots to `state\screenshots\` with the READ-ME warning file (human-only, never attached to LLM).

- [ ] **Step 1:** Copy `e2e/run.mjs` from the Learning Tool harness and rewrite app-launch: instead of Electron, `spawn cmd /c pnpm build` in the tree, then serve `dist/` (spawn `vite preview --port <free>` or a tiny static server in the harness), then launch Playwright chromium against `http://127.0.0.1:<port>`. Keep the isolated-data-dir concept as an env var hook (`GROUNDWORK_DATA_URL`) the app's data layer will honor in M1+ — the shell ignores it.
- [ ] **Step 2:** `scenarios/first-launch.mjs`: navigate to `/`, expect `data-testid="app-shell"` visible and page text containing "Groundwork"; assert zero console errors. DOM-text/a11y assertions only.
- [ ] **Step 3:** `cmd /c npm install` in `devteam\e2e\` (playwright), then `npx playwright install chromium`.
- [ ] **Step 4:** Run `node devteam\e2e\run.mjs --tree "devteam\worktree"`. Expected: 1/1 scenarios pass; report written; screenshot + warning file exist.
- [ ] **Step 5:** Init `devteam\e2e\` as its own git repo (same as Learning Tool) and commit; note in README that scenarios are the tester agent's to extend.

### Task 6: Dashboard mirror

**Files:**
- Create: `devteam/dashboard/index.html`, `serve.mjs`, `dash-browser.cjs`, `dom-check.mjs`, `devteam/dashboard.cmd`

**Interfaces:**
- Consumes: `devteam/state/state.json` + `workspace/queue.json` (same shapes as Learning Tool).
- Produces: read-only status page at `http://127.0.0.1:7790`.

- [ ] **Step 1:** Copy the three dashboard files + `dashboard.cmd`; retitle "Learning Tool" → "Groundwork"; change port 7788 → 7790 everywhere; re-point state/workspace paths to this project's `devteam\`.
- [ ] **Step 2:** Run `node devteam\dashboard\serve.mjs` in background; fetch `http://127.0.0.1:7790` — expect 200 and HTML mentioning "Groundwork"; run `dom-check.mjs` if the Learning Tool one exists — expected pass. Stop server.
- [ ] **Step 3:** Commit.

### Task 7: Seed workspace + start the team

**Files:**
- Create: `devteam/workspace/queue.json`, `devteam/workspace/features/F-001/spec.md` (planner refines), `devteam/workspace/review-notes/`, `devteam/workspace/proposals/`

**Interfaces:**
- Consumes: design doc §8 (M1 = accounts & setup).
- Produces: a queue the gv-planner accepts and extends.

- [ ] **Step 1:** Write `queue.json` with F-001: `{ id: "F-001", title: "M1 groundwork: app shell polish + data-layer abstraction + login screen skeleton", kind: "build", milestone: "M1", status: "planned" }` — deliberately small; the gv-planner splits M1 into F-00x from the design doc. Leave F-002+ to the planner.
- [ ] **Step 2:** Sanity-run the planner once manually: `opencode run --agent gv-planner` against the workspace (the orchestrator does this too; a manual run proves the agent is installed and can read the design doc). Expected: `QUEUE_UPDATED` with M1 features queued; specs written under `workspace/features/`.
- [ ] **Step 3:** Start the team: launch `devteam\run.cmd` in a background console. Verify within ~2 minutes that `devteam\state\logs\orchestrator.log` shows the orchestrator picked up F-001 (or the planner's first feature) and that the dashboard at 7790 reflects it.
- [ ] **Step 4:** Do NOT commit state changes (state/ is gitignored). Final commit of anything pending; report to Joseph: what's running, where to look (dashboard 7790, MORNING-REVIEW path), how to stop.
