# PROP-4 — Orchestrator: auto-extract the verdict JSON before spending a recovery turn

**Problem.** When a tester or PM finishes its work but forgets to write the verdict file, the orchestrator currently spends an entire extra turn (a nudge re-sent into the same session) just to produce that small JSON file. The prompt templates themselves record how often this happens: testerPrompt says it "has happened repeatedly" (prompts.mjs L129) and pmPrompt says "has happened on most features so far" (L173). At measured tester averages of 2.44M input tokens/turn, every avoidable recovery turn re-sends megabytes of history.

**Evidence.**
- `devteam/scripts/lib/prompts.mjs` L176–182 (`nudgeVerdict`) and L194–203 (`plannerQueueNudgePrompt`): the existing recovery path is another model turn into the same session.
- prompts.mjs L129: "the orchestrator must run an entire extra turn just to recover it — that has happened repeatedly"; L173: "has happened on most features so far and wastes real time and tokens on every one."
- Cost scale: team total 25,894,594 input tokens over 15 turns (avg 1.73M); tester sessions ses_dd80a7600… reached 2.96M→3.54M and ses_dd852ddcef… 2.70M→2.75M (review-notes/2026-11-29-token-heavy.md), so a nudge into one of these sessions costs millions of input tokens to produce a ≤200-byte file.
- The required shapes are strict and machine-checkable: `{ "verdict": "PASS"|"FAIL", "summary": string, "requiredFixes": string[], "humanReviewNeeded": boolean }` (L123–124) and the PM shape (L159–167).

**Proposed change.** In `run.mjs`, after a tester/PM turn ends and before dispatching `nudgeVerdict`: if the verdict file is missing, scan the final assistant message for a JSON object matching the required shape exactly (strict key-set + type validation, no extra keys); if exactly one match is found, write it atomically to the verdict path and treat the turn as complete. Fall back to the nudge turn only when extraction fails or the match is ambiguous.

**Risk.** Low. Worst case is a malformed verdict written from the agent's own final message — but the shape is validated strictly, and both verdict files are downstream-reviewable artifacts (PM verdicts are reviewed at stage transitions; test-verdicts drive requiredFixes). Guard: never extract from a message that merely *quotes* the template — require it to be the only JSON object in the final message and to differ from the template placeholder.

**Estimated size.** S–M (one extraction function in `run.mjs` + prompt note "end your reply with the verdict JSON" already effectively exists via L124/L159).
