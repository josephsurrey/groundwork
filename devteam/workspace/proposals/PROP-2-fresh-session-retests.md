# PROP-2 — Make tester RE-TEST cycles start a fresh session (mirror the builder-rework pattern)

**Problem.** Builder rework deliberately starts a fresh session; tester re-tests pile onto the already-huge tester session. The result is visible in the measurements: the F-003 tester session (`ses_dd80a7600ffe9q9nNumqguGAUz`) grew from 2,963,744 to 3,537,250 input tokens across consecutive re-test turns — the session was already near the defect threshold when the re-test began, and the re-test's full gate + E2E outputs were appended on top.

**Evidence.**
- `devteam/scripts/lib/prompts.mjs` L86–93 (`builderReworkPrompt`): "This is a FRESH session: your prior build conversation is deliberately NOT in your context (resuming it would re-send megabytes of history for a targeted fix). Re-establish state from disk instead…" — with state recovery via git status, build-report.md, test-report.md.
- `testerRerunPrompt` (prompts.mjs L134–139) has NO fresh-session language; `devteam/scripts/lib/opencode.mjs` L16–17 confirms `--session <id>` continues the existing session, which is how re-tests are delivered to the same session id recorded in `workspace/queue.json` (F-003 `testerSession`, `reworks: 2` at L42–46).
- Review notes `2026-11-29-token-heavy.md` L21–30: same session id (ses_dd80a7600…) recorded at 2.96M then 3.54M input tokens. Tester average is 2.44M in/turn (14,619,723 over 6 turns), so each avoidable history re-send costs on the order of millions of tokens.
- F-002 shows the same shape: one tester session (ses_dd852ddceffeeK7ij0qYyr5F2N) logged at 2.70M and 2.75M.

**Proposed change.** In `testerRerunPrompt`, add the same fresh-session block the builder gets: state re-establishment from `test-report.md`, `test-verdict.json`, `git log` on the feature branch, and the `fixSummary` (which the prompt already requires to list the fixed points). The orchestrator's re-test dispatch then starts a new session instead of resuming the old one.

**Risk.** Low–medium. A fresh session loses the tester's memory of its earlier probe; mitigated because the prior test-report.md is the durable record (the prompt already demands charter, findings, and coverage sections be written there) and the fixSummary bounds what must be re-verified. Worst case: a redundant small probe — bounded by the PROP-1 budget block.

**Estimated size.** S (prompt change + one orchestrator dispatch tweak in `run.mjs`).
