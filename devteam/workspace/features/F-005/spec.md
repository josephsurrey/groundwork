# F-005 — M1: pre-stage-review verification pass (verify)

- Milestone: M1 — verify feature, runs after F-004 merges. Kind: verify.
  This feature produces the evidence pack for the M1 PM stage review.
- References: design doc §8 (milestone ends with a PM stage-review + manual
  testing guide + dated amendments); working agreement (gates before
  proposals; utilitarian language; text-only agents).
- Depends on: F-004 merged. Must complete before the M1 PM stage review.

## Verification checklist (each item: PASS/FAIL + evidence; FAIL → exact repro)

1. Run all five gates from the worktree root (`cmd /c pnpm lint`, `typecheck`,
   `test`, `secret-scan`, `smoke`); record each result line.
2. Run the E2E harness:
   `node "C:\Users\Joseph\Documents\Projects\Gardening Management\devteam\e2e\run.mjs" --tree "C:\Users\Joseph\Documents\Projects\Gardening Management\devteam\worktree"`.
   All scenarios pass; review `e2e-latest.json` per-scenario results.
3. Walk every acceptance criterion of F-001, F-002, F-003, F-004 and cite the
   concrete evidence (test name, gate output line, E2E scenario, or DOM
   inspection note) for each; anything uncited counts as FAIL.
4. Execute `docs/testing/m1.md` step-by-step against the built app (preview +
   DOM inspection, text/a11y only) and confirm each step's expected result is
   observable; flag any step a non-technical human could not follow.
5. Utilitarian scan: grep `src/**` for `box-shadow`, `gradient`,
   `border-radius` — expect zero hits.
6. `secret-scan` clean; confirm no `VITE_SUPABASE_*` values, service keys, or
   other credentials in any committed file; fixture credentials are documented
   as non-secret.
7. Correct-forward check (§7.17): the data seam exposes no account-deletion
   path; disabled accounts cannot sign in.
8. Design doc Amendment record contains the dated 2026-11-30 data-layer
   abstraction entry (F-001) and any entries F-002–F-004 required.
9. Text-only compliance: `git log --stat`/diff file lists for the M1 branches
   show no added image/PDF files and none were read.
10. Write the report to `workspace/features/F-005/report.md` ending with a
    single bottom line: `READY-FOR-STAGE-REVIEW` or `NOT-READY: <reasons>`.

## Out of scope

Fixing any issues found (file them; fixes return through the queue as new
build features). Deciding the stage transition or writing the pm-verdict
(that is gv-pm's job). Queuing the M1 checkpoint (planner does that only once
the PM verdict sets `nextStageOk=true`).
