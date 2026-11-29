// F-004 AC3 as a permanent guard: the phone-usable-chrome rules and the
// utilitarian design language are contractual (design doc §5 large text /
// glove-tap targets, §11 utilitarian renderer). If a rule is deleted or a
// decorative styling property sneaks into src/**, these tests fail instead of
// the design language eroding silently.
//
// Note: the forbidden decorative property names are assembled from fragments
// below so that this file never contains them literally — a grep-based check
// over src/** must stay at zero matches, and this file is inside src/**.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Raw contents of every src/**\/{ts,tsx,css} file, via Vite's raw import.
 * (Vitest stubs `.css` raw imports to an empty string, so styles.css itself
 * is read from disk below; everything else is covered here.)
 */
const sources = import.meta.glob("./**/*.{ts,tsx,css}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

const FORBIDDEN_DECORATIVE = new RegExp(
  [
    ["box", "shadow"].join("-"), // kebab-case shadow property
    ["grad", "ient"].join(""), // colour-blend fills
    ["border", "radius"].join("-"), // kebab-case rounding property
    ["box", "Shadow"].join(""), // camelCase (React inline styles)
    ["border", "Radius"].join(""), // camelCase (React inline styles)
  ].join("|"),
);

interface RuleBlock {
  selectors: string[];
  body: string;
}

/** Splits flat CSS (no nesting in this codebase) into selector/body pairs. */
function ruleBlocks(cssText: string): RuleBlock[] {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: RuleBlock[] = [];
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    blocks.push({
      selectors: match[1].split(",").map((selector) => selector.trim()),
      body: match[2],
    });
  }
  return blocks;
}

describe("phone-usable chrome CSS (F-004 AC3)", () => {
  it("pins the base font-size on :root to at least 16px", () => {
    const root = ruleBlocks(css).find((block) =>
      block.selectors.includes(":root"),
    );
    expect(root).toBeDefined();
    const size = /font-size:\s*([\d.]+)px/.exec(root!.body);
    expect(size).not.toBeNull();
    expect(Number(size![1])).toBeGreaterThanOrEqual(16);
  });

  it("gives buttons, inputs, and selects a 44px minimum tap target", () => {
    const tap = ruleBlocks(css).find(
      (block) =>
        ["button", "input", "select"].every((s) =>
          block.selectors.includes(s),
        ) && /min-height/.test(block.body),
    );
    expect(tap).toBeDefined();
    const minHeight = /min-height:\s*([\d.]+)px/.exec(tap!.body);
    const minWidth = /min-width:\s*([\d.]+)px/.exec(tap!.body);
    expect(minHeight).not.toBeNull();
    expect(minWidth).not.toBeNull();
    expect(Number(minHeight![1])).toBeGreaterThanOrEqual(44);
    expect(Number(minWidth![1])).toBeGreaterThanOrEqual(44);
  });

  it("keeps src/** free of the forbidden decorative styling properties", () => {
    const offenders = Object.entries(sources)
      .filter(([path, text]) => path !== "./styles.css" && FORBIDDEN_DECORATIVE.test(text))
      .map(([path]) => path);
    if (FORBIDDEN_DECORATIVE.test(css)) offenders.push("./styles.css");
    expect(offenders).toEqual([]);
  });
});
