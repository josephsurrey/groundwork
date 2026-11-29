# AGENTS.md — Groundwork

Task-management PWA for the gardening & grounds team at a retirement village.
Built by an autonomous dev team (gv-* agents); this file is the shared working
agreement every agent reads first.

## Current state

M1 (Accounts & setup) is complete — **M1 stage review PASSED** (2026-11-30;
`nextStageOk: true` in `devteam/workspace/features/pm-verdict.json`, on the
strength of the F-005 verification pass). The M1 manual testing guide lives
at `docs/testing/m1.md`; follow it for the milestone manual test pass. The
five dev-team gates (`lint`, `typecheck`, `test`, `secret-scan`, `smoke`)
pass. Next milestone: **M2 (Quick capture)**, queued as F-007..F-012.
Still absent: task capture (M2, next), offline support (M4), deploy
enablement (hosting credentials are a human step).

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
