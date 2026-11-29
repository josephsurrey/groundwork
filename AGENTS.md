# AGENTS.md — Groundwork

Task-management PWA for the gardening & grounds team at a retirement village.
Built by an autonomous dev team (gv-* agents); this file is the shared working
agreement every agent reads first.

## Current state

Empty PWA shell: Vite + React 18 + TypeScript in the repo root, rendering a
single `<main data-testid="app-shell">` wrapping an `<h1>Groundwork</h1>` (the
testid and the visible text are contractual — smoke gate and E2E assert them).
The five dev-team
gates (`lint`, `typecheck`, `test`, `secret-scan`, `smoke`) pass. M0
scaffolding in progress; no product features implemented yet. No backend, no
data layer, no offline support (offline registration is M4).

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
