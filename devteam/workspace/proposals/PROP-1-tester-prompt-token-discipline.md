# PROP-1 — Add the token-discipline budget block to the TESTER prompt (it is missing there)

**Problem.** The tester is by far the team's biggest token consumer, and unlike the builder its prompt carries no token-discipline budget. Cost is context-history, not verbosity: across all 15 measured turns the team spent 25,894,594 input tokens for only 142,999 output tokens (≈181:1). The tester alone accounts for 14,619,723 input tokens (56.5% of the total) over 6 turns — 2.44M input/turn on average, vs 2.08M for the builder and 0.59M for the PM.

**Evidence.**
- Orchestrator measurements (2026-11-29/30): gv-tester 6 turns / 14,619,723 in / 81,101 out; gv-builder 4 turns / 8,327,934 in / 45,416 out; gv-pm 5 turns / 2,946,937 in / 16,482 out. Three turns exceed the 2M defect threshold: builder/F-003 3.81M, tester/F-003 3.54M, tester/F-003 2.96M.
- `devteam/scripts/lib/prompts.mjs` L78–83: `builderPrompt` already carries a measured, effective block ("every model call inside your turn re-sends your whole conversation — context cost grows QUADRATICALLY with turns, measured live at 4.86M input tokens/turn before this rule"; ~45-tool-call budget; "keep each tool result small").
- `testerPrompt` (prompts.mjs L95–132) contains NO equivalent block. It mandates the heaviest workload of any role (L111–114): `pnpm test`, all five gates, the full E2E suite, new E2E scenarios, re-runs of failed scenarios, and a FINAL full-suite run — each emitting large tool outputs into history that is re-sent on every subsequent model call.
- Workspace review note `review-notes/2026-11-29-token-heavy.md` logs five separate incidents ≥2.7M input tokens since 2026-11-29, four of them tester sessions.

**Proposed change.** Copy the L78–83 token-discipline block verbatim into `testerPrompt` (and the shorter PM prompt if desired), with one tester-specific addition: "the FINAL full-suite run is the only run whose complete output you need in context; for every earlier gate/E2E run, pipe output through `Select-Object -Last 15` and record only counts." Size S — a prompt edit in `devteam/scripts/lib/prompts.mjs`.

**Risk.** Very low. Adds ~500 tokens once per session (initial prompt ≈5–6KB ≈1.5k tokens, i.e. <0.1% of a measured 2.4M-turn). Slight chance the tester under-documents an earlier failing run; mitigated because the EVIDENCE RULE (L114) already requires recording both results of any failed scenario in test-report.md.

**Estimated size.** S.
