// F-004 AC3 as a permanent guard: the phone-usable-chrome rules and the
// utilitarian design language are contractual (design doc §5 large text /
// glove-tap targets, §11 utilitarian renderer). If a rule is deleted or a
// decorative styling property sneaks into src/**, these tests fail instead of
// the design language eroding silently.
//
// Note: the forbidden decorative property names are assembled from fragments
// below so that this file never contains them literally — a grep-based check
// over src/** must stay at zero matches, and this file is inside src/**.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL(".", import.meta.url));
const css = readFileSync(join(srcDir, "styles.css"), "utf8");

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

/** Every .ts/.tsx/.css file under src/, recursively. */
function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (/\.(ts|tsx|css)$/.test(entry.name)) yield full;
  }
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
    const offenders: string[] = [];
    for (const file of sourceFiles(srcDir)) {
      if (FORBIDDEN_DECORATIVE.test(readFileSync(file, "utf8"))) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
