// F-039 verification guard: the two formerly-racy SyncStatus panel tests
// ("offline with pending records", "failed records") must keep awaiting the
// component's settled initial-outbox-read state. F-038's PM verdict
// (2026-12-02, disposition 1) measured the race at ~7–10% when the tests
// asserted immediately after findByTestId — which resolves on element
// existence while the panel's initial state is computed from an empty
// outbox (SyncStatus.tsx's useSyncStatus seeds summarizeOutbox(online, [])).
// The F-039 rider moved both waiting-count assertions into waitFor and gave
// the failed-marker finders an explicit generous timeout; a gv-tester probe
// additionally showed a stalled outbox read >1s fails a default-timeout
// waitFor while a 5s one survives, so the waitFor calls carry the same
// explicit timeout. These guards pin the settled-await mechanics so the race
// cannot silently return: an assertion moving out of waitFor, a finder
// losing its explicit timeout, or a weakened asserted string fails here
// instead of the flake reappearing intermittently — the worst kind, passing
// nine runs in ten and failing the stage-review evidence run.
//
// All assertions are on file text (src/SyncStatus.test.tsx source) — no
// image or PDF file is read by these tests (text-only working agreement).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync("src/SyncStatus.test.tsx", "utf8");

/** All matches of a global regex as { text, index } pairs. */
function matchesOf(pattern: RegExp): Array<{ text: string; index: number }> {
  const re = new RegExp(pattern.source, pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`);
  const found: Array<{ text: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    found.push({ text: m[0], index: m.index });
  }
  return found;
}

/** True when an `expect(text.textContent)` chain opens directly inside a
 * `waitFor(() =>` call — the settled-await shape (vs a bare assertion). */
function opensInsideWaitFor(assertionIndex: number): boolean {
  const prefix = source.slice(Math.max(0, assertionIndex - 80), assertionIndex);
  return /await waitFor\(\s*\(\)\s*=>\s*$/.test(prefix);
}

/** True when the assertion statement closes with the rider's explicit
 * generous timeout: `), { timeout: SETTLED_TIMEOUT_MS });`. */
function closesWithSettledTimeout(assertion: { text: string; index: number }): boolean {
  const tail = source.slice(
    assertion.index + assertion.text.length,
    assertion.index + assertion.text.length + 120,
  );
  return /^\s*\)\s*,\s*\{\s*timeout:\s*SETTLED_TIMEOUT_MS\s*,?\s*\}\s*,?\s*\)\s*;/.test(
    tail,
  );
}

/** Panel-count assertions on the settled state: every occurrence of
 * `expect(text.textContent).toContain("<needle>")` must open inside waitFor
 * AND carry the explicit SETTLED_TIMEOUT_MS option. The receiver-scoped
 * match keeps the capture-confirmation's `syncLine.textContent` assertion
 * (legitimately synchronous — it renders after the enqueue) out of scope. */
function settledCountAssertions(needle: string): Array<{ text: string; index: number }> {
  const pattern = new RegExp(
    `expect\\(text\\.textContent\\)\\.toContain\\(\\s*"${needle}"`,
  );
  return matchesOf(pattern);
}

describe("SyncStatus panel race guard (F-039 rider, F-038 PM disposition 1)", () => {
  it("both panel waiting-count assertions are settled awaits: inside waitFor with the explicit SETTLED_TIMEOUT_MS", () => {
    for (const needle of ["2 tasks waiting to sync", "1 task waiting to sync"]) {
      const found = settledCountAssertions(needle);
      expect(
        found.length,
        `the panel must assert "${needle}" against text.textContent at least once`,
      ).toBeGreaterThanOrEqual(1);
      for (const assertion of found) {
        expect(
          opensInsideWaitFor(assertion.index),
          `"${needle}" must be awaited inside waitFor(() => expect(text.textContent)...) — ` +
            "a bare assertion after findByTestId re-introduces the F-038 race " +
            "(findByTestId resolves on element existence, not settled state)",
        ).toBe(true);
        expect(
          closesWithSettledTimeout(assertion),
          `"${needle}" waitFor must carry the explicit { timeout: SETTLED_TIMEOUT_MS } ` +
            "option — the settled re-render can exceed the 1s default under load",
        ).toBe(true);
      }
    }
  });

  it("the failed-marker finders carry the explicit generous timeout; no bare 1s-default finder remains", () => {
    expect(source).toMatch(/const SETTLED_TIMEOUT_MS\s*=\s*5_000/);
    for (const id of ["sync-failed-marker", "sync-failed-task"]) {
      expect(
        source,
        `findByTestId("${id}") must pass { timeout: SETTLED_TIMEOUT_MS } as the ` +
          "third (waitForOptions) argument",
      ).toMatch(
        new RegExp(
          `"${id}",\\s*\\{\\},\\s*\\{\\s*timeout:\\s*SETTLED_TIMEOUT_MS\\s*,?\\s*\\}`,
        ),
      );
      expect(
        source,
        `a bare findByTestId("${id}") (1s default timeout) is the F-038 race — ` +
          "it must not return",
      ).not.toMatch(new RegExp(`findByTestId\\(\\s*"${id}"\\s*\\)`));
    }
  });

  it("no expected user-visible string was weakened: the rider's asserted strings survive byte-identical", () => {
    for (const asserted of [
      "Offline",
      "2 tasks waiting to sync",
      "1 task waiting to sync",
      "1 change failed to sync",
      "Clear fallen leaves from the walkway",
    ]) {
      expect(
        source.includes(asserted),
        `the asserted string "${asserted}" must survive the stabilization unchanged`,
      ).toBe(true);
    }
  });
});
