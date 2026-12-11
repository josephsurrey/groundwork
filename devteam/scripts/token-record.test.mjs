// F-055 (PROP-31 + PROP-37): tokenLog per-request observability.
//
// Pins the recording side of the new tokenLog fields (requestCount,
// maxRequestInput, cachedInput):
//   * sumSessionUsage / cachedInputFromMessage (lib/opencode.mjs) -- the pure
//     per-request summation and the cached-input extraction (present / absent
//     / malformed usage shapes).
//   * recordTurnTokens (run.mjs) -- the cap-and-append keeps legacy tokenLog
//     entries unbroken, records the new fields when present, and survives a
//     legacy-shaped usage without them.
// Injectable context follows the breakerReading pattern, so nothing here
// spawns the real opencode API or touches state.json.
import { describe, expect, it } from "vitest";

import { cachedInputFromMessage, sumSessionUsage } from "./lib/opencode.mjs";
import { recordTurnTokens } from "./run.mjs";

function assistant(tokens, extra = {}) {
  return { type: "assistant", tokens, ...extra };
}

describe("cachedInputFromMessage (F-055, PROP-37)", () => {
  it("present: opencode-normalized cache-read locations", () => {
    expect(cachedInputFromMessage(assistant({ input: 10, cache: { read: 4, write: 9 } }))).toBe(4);
    expect(cachedInputFromMessage(assistant({ input: 10, cacheRead: 7 }))).toBe(7);
    expect(cachedInputFromMessage(assistant({ input: 10, cache_read: 6 }))).toBe(6);
    expect(cachedInputFromMessage(assistant({ input: 10, cached: 3 }))).toBe(3);
    expect(cachedInputFromMessage(assistant({ input: 10, cachedInput: 5 }))).toBe(5);
  });

  it("present: the provider-usage locations PROP-37 cites", () => {
    expect(
      cachedInputFromMessage(assistant({ input: 10 }, { usage: { prompt_tokens_details: { cached_tokens: 8 } } })),
    ).toBe(8);
    expect(
      cachedInputFromMessage(
        assistant({ input: 10 }, { provider: { usage: { prompt_tokens_details: { cached_tokens: 2 } } } }),
      ),
    ).toBe(2);
  });

  it("both shapes populated: the max wins, never a double count", () => {
    const same = assistant(
      { input: 10, cache: { read: 8 } },
      { usage: { prompt_tokens_details: { cached_tokens: 8 } } },
    );
    expect(cachedInputFromMessage(same)).toBe(8);
    const differing = assistant(
      { input: 10, cache: { read: 8 } },
      { usage: { prompt_tokens_details: { cached_tokens: 3 } } },
    );
    expect(cachedInputFromMessage(differing)).toBe(8);
  });

  it("absent: every tolerated location missing reads 0", () => {
    expect(cachedInputFromMessage(assistant({ input: 10, output: 2, reasoning: 1 }))).toBe(0);
    expect(cachedInputFromMessage({})).toBe(0);
    expect(cachedInputFromMessage(null)).toBe(0);
  });

  it("malformed usage shapes contribute 0, never NaN or negatives", () => {
    expect(cachedInputFromMessage(assistant({ input: 10, cache: { read: "12" } }))).toBe(0);
    expect(cachedInputFromMessage(assistant({ input: 10, cache: { read: Number.NaN } }))).toBe(0);
    expect(cachedInputFromMessage(assistant({ input: 10, cache: { read: -5 } }))).toBe(0);
    expect(cachedInputFromMessage(assistant({ input: 10 }, { usage: { prompt_tokens_details: { cached_tokens: null } } }))).toBe(0);
  });
});

describe("sumSessionUsage (F-055, PROP-31)", () => {
  it("sums per-request deltas and adds requestCount/maxRequestInput/cachedInput", () => {
    const messages = [
      { type: "user", tokens: { input: 999 } }, // non-assistant: contributes nothing
      assistant({ input: 1_400_000, output: 2_000, reasoning: 500 }, { usage: { prompt_tokens_details: { cached_tokens: 900_000 } } }),
      assistant({ input: 600_000, output: 1_000 }),
      assistant({ input: 1_000_000, output: 3_000, reasoning: 100, cache: { read: 700_000 } }),
    ];
    expect(sumSessionUsage(messages)).toEqual({
      input: 3_000_000,
      output: 6_000,
      reasoning: 600,
      requestCount: 3,
      maxRequestInput: 1_400_000,
      cachedInput: 1_600_000,
    });
  });

  it("token-less assistant messages (a request that died mid-stream) still count as requests but no tokens", () => {
    const messages = [assistant({ input: 500_000 }), assistant({}), { type: "assistant" }];
    expect(sumSessionUsage(messages)).toEqual({
      input: 500_000,
      output: 0,
      reasoning: 0,
      requestCount: 2,
      maxRequestInput: 500_000,
      cachedInput: 0,
    });
  });

  it("legacy/absent shapes: non-array and empty inputs yield the zero sum", () => {
    expect(sumSessionUsage(undefined)).toEqual({
      input: 0, output: 0, reasoning: 0, requestCount: 0, maxRequestInput: 0, cachedInput: 0,
    });
    expect(sumSessionUsage([])).toEqual({
      input: 0, output: 0, reasoning: 0, requestCount: 0, maxRequestInput: 0, cachedInput: 0,
    });
  });
});

describe("recordTurnTokens (F-055 recording)", () => {
  const SESSION_TOKENS = {
    input: 3_000_000,
    output: 40_000,
    reasoning: 10_000,
    requestCount: 5,
    maxRequestInput: 1_400_000,
    cachedInput: 900_000,
  };

  // Capturing harness (tester-revised F-055): writeReviewNote RECORDS its
  // calls instead of throwing. The original throwing guard was vacuous — the
  // default SESSION_TOKENS input (3M) is AT/ABOVE the 2.5M
  // config.tokenHeavyTurnInput threshold, so the note fired and the throw was
  // swallowed by recordTurnTokens' own best-effort catch (silently skipping
  // the trailing log line) — the guard could never fail. Capturing pins the
  // actual note behavior in both directions instead.
  function harness(state, usage = SESSION_TOKENS) {
    const saved = [];
    const notes = [];
    const logs = [];
    // F-069 tester: the append-only sidecar is a REAL file write when
    // appendTokenLog is not injected — without this seam these tests appended
    // their fixture lines to the production devteam/state/tokenLog.jsonl on
    // every suite run (observed live: 25 F-055 fixture lines in the real
    // sidecar, one batch per full-suite run, permanent because the sidecar is
    // append-only). Captured here so isolation is auditable and future
    // assertions can pin the sidecar record too.
    const sidecar = [];
    return {
      saved,
      notes,
      logs,
      sidecar,
      context: {
        sessionTokens: () => usage,
        loadState: () => state,
        saveState: (s) => saved.push(s),
        appendTokenLog: (line) => sidecar.push(line),
        writeReviewNote: (title, message, detail) => {
          notes.push({ title, message, detail });
        },
        log: (msg) => logs.push(msg),
      },
    };
  }

  it("records the new fields onto the tokenLog entry (3M input is at/above the 2.5M heavy threshold: the token-heavy note also fires)", () => {
    const legacy = { at: "2026-12-03T09:00:00.000Z", agent: "gv-builder", feature: "F-054", phase: "build", input: 1_000, output: 10 };
    const state = { tokenLog: [legacy] };
    const { saved, notes, logs, sidecar, context } = harness(state);
    recordTurnTokens("gv-builder", "F-055", "build", "ses_x", context);
    expect(saved).toHaveLength(1);
    const entry = saved[0].tokenLog.at(-1);
    expect(entry).toMatchObject({
      agent: "gv-builder",
      feature: "F-055",
      phase: "build",
      input: 3_000_000,
      requestCount: 5,
      maxRequestInput: 1_400_000,
      cachedInput: 900_000,
    });
    expect(typeof entry.at).toBe("string");
    // The heavy note DID fire (3M >= 2.5M) with the F-032 message shape, and
    // recording completed around it: save, note, log all happened.
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("token-heavy");
    expect(notes[0].message).toBe("gv-builder/F-055 build session reached 3.0M input tokens");
    expect(notes[0].detail).toContain("consumed 3000000 input / 40000 output tokens");
    expect(logs).toEqual(["  tokens (gv-builder/build, session cumulative): in 3000000, out 40000, 5 req"]);
    // F-069: the sidecar seam is exercised — the same self-contained record
    // was handed to it and NOT to the production tokenLog.jsonl file.
    expect(sidecar).toHaveLength(1);
    expect(sidecar[0]).toEqual(entry);
  });

  it("below the heavy threshold no token-heavy note fires and the log line carries the request count", () => {
    const state = { tokenLog: [], tokensSinceOptimizer: 0 };
    const { saved, notes, logs, context } = harness(state, {
      input: 2_400_000, output: 30_000, reasoning: 9_000, requestCount: 3, maxRequestInput: 1_100_000, cachedInput: 0,
    });
    recordTurnTokens("gv-builder", "F-055", "build", "ses_w", context);
    expect(notes).toEqual([]);
    expect(logs).toEqual(["  tokens (gv-builder/build, session cumulative): in 2400000, out 30000, 3 req"]);
    expect(saved[0].tokensSinceOptimizer).toBe(2_430_000);
  });

  it("legacy tokenLog entries pass through the cap-and-append unbroken", () => {
    const legacyEntries = Array.from({ length: 50 }, (_, i) => ({
      at: `2026-12-03T0${Math.floor(i / 10)}:${i % 10}:00.000Z`,
      agent: "gv-tester",
      feature: "F-052",
      phase: "test",
      input: 100_000 + i,
      output: 1_000,
    }));
    const state = { tokenLog: legacyEntries };
    const { saved, notes, context } = harness(state, {
      input: 2_400_000, output: 30_000, reasoning: 9_000, requestCount: 3, maxRequestInput: 1_100_000, cachedInput: 0,
    });
    recordTurnTokens("gv-tester", "F-055", "test", "ses_y", context);
    expect(notes).toEqual([]); // below the heavy threshold: recording only
    const log = saved[0].tokenLog;
    expect(log).toHaveLength(50); // cap held: oldest legacy entry dropped, none broken
    expect(log[0].input).toBe(100_001); // the 50 legacy entries survived in order...
    expect(log.slice(0, 49).every((e) => e.requestCount === undefined && e.cachedInput === undefined)).toBe(true); // ...without new fields
    expect(log.at(-1).requestCount).toBe(3); // the new entry carries them
  });

  it("a legacy-shaped usage (no new fields) records unbroken with the fields absent", () => {
    const state = { tokenLog: [], tokensSinceOptimizer: 0 };
    const { saved, notes, logs, context } = harness(state, { input: 1_200_000, output: 20_000, reasoning: 5_000 });
    recordTurnTokens("gv-pm", "F-055", "pm", "ses_z", context);
    const entry = saved[0].tokenLog.at(-1);
    expect(entry.input).toBe(1_200_000);
    expect(entry.requestCount).toBeUndefined();
    expect(entry.maxRequestInput).toBeUndefined();
    expect(entry.cachedInput).toBeUndefined();
    expect(saved[0].tokensSinceOptimizer).toBe(1_220_000);
    expect(notes).toEqual([]);
    // No requestCount in the usage -> the log line keeps its pre-F-055 shape.
    expect(logs).toEqual(["  tokens (gv-pm/pm, session cumulative): in 1200000, out 20000"]);
  });

  it("a zero-sum usage (empty session: requestCount 0) still records an entry the rollup must skip", () => {
    const state = { tokenLog: [], tokensSinceOptimizer: 0 };
    const { saved, context } = harness(state, {
      input: 0, output: 0, reasoning: 0, requestCount: 0, maxRequestInput: 0, cachedInput: 0,
    });
    recordTurnTokens("gv-tester", "F-055", "test", "ses_empty", context);
    const entry = saved[0].tokenLog.at(-1);
    expect(entry).toMatchObject({ input: 0, requestCount: 0, maxRequestInput: 0, cachedInput: 0 });
    expect(saved[0].tokensSinceOptimizer).toBe(0);
  });
});
