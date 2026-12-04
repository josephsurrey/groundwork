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

  function harness(state, usage = SESSION_TOKENS) {
    const saved = [];
    return {
      saved,
      context: {
        sessionTokens: () => usage,
        loadState: () => state,
        saveState: (s) => saved.push(s),
        writeReviewNote: () => {
          throw new Error("writeReviewNote must not fire below the heavy threshold");
        },
        log: () => {},
      },
    };
  }

  it("records the new fields onto the tokenLog entry", () => {
    const legacy = { at: "2026-12-03T09:00:00.000Z", agent: "gv-builder", feature: "F-054", phase: "build", input: 1_000, output: 10 };
    const state = { tokenLog: [legacy] };
    const { saved, context } = harness(state);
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
    const { saved, context } = harness(state);
    recordTurnTokens("gv-tester", "F-055", "test", "ses_y", context);
    const log = saved[0].tokenLog;
    expect(log).toHaveLength(50); // cap held: oldest legacy entry dropped, none broken
    expect(log[0].input).toBe(100_001); // the 50 legacy entries survived in order...
    expect(log.slice(0, 49).every((e) => e.requestCount === undefined && e.cachedInput === undefined)).toBe(true); // ...without new fields
    expect(log.at(-1).requestCount).toBe(5); // the new entry carries them
  });

  it("a legacy-shaped usage (no new fields) records unbroken with the fields absent", () => {
    const state = { tokenLog: [], tokensSinceOptimizer: 0 };
    const { saved, context } = harness(state, { input: 1_200_000, output: 20_000, reasoning: 5_000 });
    recordTurnTokens("gv-pm", "F-055", "pm", "ses_z", context);
    const entry = saved[0].tokenLog.at(-1);
    expect(entry.input).toBe(1_200_000);
    expect(entry.requestCount).toBeUndefined();
    expect(entry.maxRequestInput).toBeUndefined();
    expect(entry.cachedInput).toBeUndefined();
    expect(saved[0].tokensSinceOptimizer).toBe(1_220_000);
  });
});
