# AGENTS.md — Groundwork

Task-management PWA for the gardening & grounds team at a retirement village.
Built by an autonomous dev team (gv-* agents); this file is the shared working
agreement every agent reads first.

## Current state

State as of 2026-12-01 — **M2 (Quick capture) complete; M2 stage review
PASSED** (F-012 verification pass; F-012 pm-verdict `nextStageOk: true`).
Done so far: M1 (Accounts & setup; stage review passed 2026-11-30); M2
(Quick capture, F-007..F-012 — phone capture flow: task + photo +
GPS/free-pin + text, resident-request fields optional at capture, capture
confirmation + recent-captures list; manual guide `docs/testing/m2.md`);
infra F-013..F-015 (aggregate `pnpm gates` script; skip inventory/annotation
+ direct tests for previously untested modules; Vitest coverage tooling with
a measured 95%-lines baseline threshold). The M1 manual testing guide lives
at `docs/testing/m1.md`; follow the guides for the milestone manual test
passes. The five dev-team gates (`lint`, `typecheck`, `test`, `secret-scan`,
`smoke`) pass. Next milestone: **M3 (Task board)**, queued as F-017 and
F-021..F-024, with interleaved infra F-018..F-020. Still absent: offline
outbox (M4), map & zones (M5), scheduling (M6), notifications push/email
(M7), reporting (M8); deploy enablement remains a human-credentialed step.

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
