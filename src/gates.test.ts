import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-013 contract: the aggregate `pnpm gates` script must run exactly the five
// dev-team gates, in the working-agreement order, strictly via the existing
// package.json scripts. These tests lock that contract so neither side can
// silently drift: the five gate definitions stay byte-identical (acceptance
// criterion 3), `gates` maps to scripts/gate-all.mjs, gate-all.mjs's sequence
// matches the working-agreement order, and gate-all.mjs delegates rather than
// duplicating gate logic. The command-level behaviours (exit 0 and compact
// output on pass; fail tail and stop-on-first-failure) are verified by running
// `cmd /c pnpm gates` directly — spawning it from inside `pnpm test` would
// recurse into the test gate.

const REQUIRED_GATES = ["lint", "typecheck", "test", "secret-scan", "smoke"] as const;

// Byte-exact definitions the working agreement relies on (unchanged by F-013).
const GATE_COMMANDS: Record<(typeof REQUIRED_GATES)[number], string> = {
  lint: "eslint .",
  typecheck: "tsc --noEmit",
  test: "vitest run",
  "secret-scan": "node scripts/gate-secret-scan.mjs",
  smoke: "node scripts/gate-smoke.mjs",
};

function packageJsonScripts(): Record<string, string> {
  const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  return (JSON.parse(raw) as { scripts: Record<string, string> }).scripts;
}

function gateAllGateList(): string[] {
  const raw = readFileSync(new URL("../scripts/gate-all.mjs", import.meta.url), "utf8");
  const match = raw.match(/const GATES = \[([^\]]*)\]/);
  if (!match) throw new Error("scripts/gate-all.mjs no longer declares a GATES array");
  return match[1]
    .split(",")
    .map((entry) => entry.trim().replace(/^["']|["']$/g, ""))
    .filter((entry) => entry.length > 0);
}

describe("aggregate gates script (F-013)", () => {
  it("exposes `gates` and leaves the five gate definitions byte-identical (AC3)", () => {
    const scripts = packageJsonScripts();
    expect(scripts.gates).toBe("node scripts/gate-all.mjs");
    for (const gate of REQUIRED_GATES) {
      expect(scripts[gate]).toBe(GATE_COMMANDS[gate]);
    }
  });

  it("runs exactly the five dev-team gates in working-agreement order", () => {
    expect(gateAllGateList()).toEqual([...REQUIRED_GATES]);
  });

  it("delegates to the package.json scripts instead of duplicating gate logic", () => {
    const raw = readFileSync(new URL("../scripts/gate-all.mjs", import.meta.url), "utf8");
    expect(raw).toMatch(/spawn\("cmd", \["\/c", "pnpm", name\]/);
    for (const marker of ["eslint", "tsc ", "gate-secret-scan", "gate-smoke"]) {
      expect(raw).not.toContain(marker);
    }
  });
});
