import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-018 verification guards: `pnpm test` output must be free of the Node
// `ExperimentalWarning: localStorage ...` noise, and the suppression must be
// SCOPED to that warning class — spec deliverable 1 ("Do NOT blanket-silence
// all warnings") and AC3 ("warnings other than `ExperimentalWarning` are not
// suppressed by the mechanism") are behavioral claims, so these guards verify
// behavior, not just config text:
//
//   * a child node process is spawned with the exact execArgv flags declared
//     in vite.config.ts (the same flags vitest hands every fork worker) and
//     must still PRINT a DeprecationWarning and a custom-typed process
//     warning while NOT printing an ExperimentalWarning;
//   * a control run WITHOUT the flags must print the real localStorage
//     ExperimentalWarning — proving the noise F-018 removes is real, and that
//     the config (not some Node version change) is what suppresses it.
//
// Node CLI facts (https://nodejs.org/api/cli.html, v26): `--no-warnings`
// "Silence[s] all process warnings (including deprecations)" — passing it a
// value (`--no-warnings=ExperimentalWarning`) is NOT a documented filtered
// form and the value is silently ignored, so it blanket-silences. The
// documented filtered form is `--disable-warning=code-or-type` (added in
// v21.3.0), which silences only warnings matching that code or type. These
// guards fail while the config carries the blanket form; if a future change
// switches mechanism entirely (e.g. the spec's scratch --localstorage-file
// alternative), this file is consciously updated alongside it, as with the
// F-015 guards.
//
// All assertions are on process output and file text — no image or PDF file
// is read by these tests (text-only working agreement).

const repoRoot = new URL("../", import.meta.url);

const read = (relativePath: string): string =>
  readFileSync(new URL(relativePath, repoRoot), "utf8");

/** The execArgv flags vite.config.ts declares for vitest fork workers. */
function configExecArgv(): string[] {
  const config = read("vite.config.ts");
  const match = config.match(/execArgv:\s*\[([^\]]*)\]/);
  if (!match) {
    throw new Error(
      "vite.config.ts no longer declares poolOptions.forks.execArgv",
    );
  }
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** Spawn node with the exact flags the vitest config gives its fork workers. */
function runNode(flags: string[], script: string) {
  const nodeExe =
    (globalThis as unknown as { process?: { execPath?: string } }).process
      ?.execPath ?? "node";
  return spawnSync(nodeExe, [...flags, "-e", script], {
    encoding: "utf8",
    timeout: 15000,
  });
}

// Touches the experimental localStorage global (which is what emits the real
// warning in every vitest fork) and emits three synthetic warnings of
// different classes, then prints a sentinel after a tick so every warning
// has flushed before the process exits.
const probeScript = [
  "const touched = typeof localStorage !== 'undefined';",
  "process.emitWarning('gw-dep-probe', 'DeprecationWarning');",
  "process.emitWarning('gw-custom-probe', 'GroundworkProbeWarning');",
  "process.emitWarning('gw-exp-probe', 'ExperimentalWarning');",
  "setTimeout(() => console.log('sentinel:touched=' + touched), 50);",
].join("\n");

describe("test-gate warning suppression (F-018 deliverable 1, AC1, AC3)", () => {
  it("vite.config.ts suppresses the localStorage ExperimentalWarning with the DOCUMENTED filtered form --disable-warning (not the blanket --no-warnings)", () => {
    // --no-warnings "Silence[s] all process warnings (including
    // deprecations)" (https://nodejs.org/api/cli.html#--no-warnings); giving
    // it a value is not a documented filtered form and the value is ignored,
    // so `--no-warnings=ExperimentalWarning` blanket-silences. The documented
    // filtered form is --disable-warning=code-or-type
    // (https://nodejs.org/api/cli.html#--disable-warningcode-or-type, added
    // in v21.3.0).
    expect(
      configExecArgv(),
      "vite.config.ts must suppress ONLY the ExperimentalWarning class: use " +
        'execArgv: ["--disable-warning=ExperimentalWarning"] (the documented ' +
        "filtered form, Node >= 21.3). Node reads --no-warnings=TYPE as plain " +
        "--no-warnings and ignores the value, so the current flags silence ALL " +
        "process warnings — that violates spec deliverable 1 and AC3.",
    ).toEqual(["--disable-warning=ExperimentalWarning"]);
  });

  it("the configured execArgv is NOT a blanket silencer: non-Experimental warnings still print, ExperimentalWarning does not (AC3)", () => {
    const result = runNode(configExecArgv(), probeScript);
    expect(
      result.status,
      "the configured execArgv flags must be accepted by this Node",
    ).toBe(0);
    expect(result.stdout).toContain("sentinel:touched=");
    expect(result.stderr).toMatch(/DeprecationWarning: gw-dep-probe/);
    expect(result.stderr).toMatch(/GroundworkProbeWarning: gw-custom-probe/);
    expect(result.stderr).not.toMatch(/ExperimentalWarning/);
  });

  it("control: WITHOUT the flags, touching localStorage emits the real ExperimentalWarning (the noise F-018 removes is real)", () => {
    const result = runNode([], probeScript);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("sentinel:touched=");
    expect(result.stderr).toMatch(
      /ExperimentalWarning: localStorage is not available because --localstorage-file was not provided/,
    );
    // The control also proves the synthetic classes DO print when not
    // suppressed, so the AC3 guard above fails for the right reason.
    expect(result.stderr).toMatch(/DeprecationWarning: gw-dep-probe/);
    expect(result.stderr).toMatch(/GroundworkProbeWarning: gw-custom-probe/);
  });

  it("the suppression mechanism is documented in a dated config comment (deliverable 1)", () => {
    const config = read("vite.config.ts");
    expect(config).toMatch(/F-018 \(2026-12-01\)/);
    expect(config).toMatch(/ExperimentalWarning/);
  });

  it("no last-resort NODE_OPTIONS in the test script and no scratch --localstorage-file mechanism (deliverables 1-2)", () => {
    const pkg = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.test).toBe("vitest run");
    const config = read("vite.config.ts");
    expect(config).not.toMatch(/--localstorage-file/);
    const gitignore = read(".gitignore");
    expect(gitignore).not.toMatch(/localstorage/i);
  });
});
