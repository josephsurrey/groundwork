import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configDefaults } from "vitest/config";

import config from "../vite.config";

// F-071 (PROP-51) verification guard: run-agents-stamp.test.mjs runs
// SERIALLY inside the plain `pnpm test` gate. The pin lives in vite.config.ts
// as a two-project split — the file gets its own project whose forks pool
// runs singleFork (vitest's dedicated serial wave: the pool executes
// singleFork specs in a separate sequential wave, isolated from the parallel
// wave), and the "unit" project carries vitest's default include with the
// serial file excluded so it never runs twice per gate. Same
// one-worker-at-a-time family as F-054's coverage --maxWorkers=1 pin, which
// only covers the coverage gate — this guard covers the test gate.
//
// This file reads the EFFECTIVE config (the imported vite.config module, not
// a text scrape) so a typo'd project shape — e.g. singleFork on the wrong
// project, or the file left in the parallel include — fails here instead of
// re-arming the documented flake (run-agents-stamp spawns real git children;
// under parallel-fork load the 5 s birpc onTaskUpdate timeout fires with
// every assertion passing — F-063/F-064 history in that file).
//
// No image or PDF file is read by these tests (text-only working agreement).

const SERIAL_FILE = "devteam/scripts/run-agents-stamp.test.mjs";

interface PinnedProject {
  name?: string;
  pool?: string;
  include?: string[];
  exclude?: string[];
  poolOptions?: {
    forks?: { singleFork?: boolean; execArgv?: string[] };
  };
}

const testConfig = (
  config as unknown as {
    test?: { projects?: Array<{ test?: PinnedProject }> };
  }
).test;

const projects = (testConfig?.projects ?? []).map((project) => project.test ?? {});
const serialProjects = projects.filter((project) =>
  (project.include ?? []).includes(SERIAL_FILE),
);

describe("test-gate serial pin (F-071, PROP-51)", () => {
  it("the test gate is a two-project split, both named", () => {
    expect(projects).toHaveLength(2);
    expect(projects.map((project) => project.name)).toEqual([
      "agents-stamp-serial",
      "unit",
    ]);
  });

  it("run-agents-stamp.test.mjs is classified serial: its own singleFork forks project (the vitest 3 serial wave)", () => {
    expect(
      serialProjects,
      "exactly one project must include the serial file",
    ).toHaveLength(1);
    const serial = serialProjects[0]!;
    // The pinned file must exist — a renamed suite would otherwise leave the
    // serial project pointing at a path that matches nothing.
    expect(
      existsSync(new URL(`../${SERIAL_FILE}`, import.meta.url)),
    ).toBe(true);
    // The serial wave only exists for the forks pool (the pool splits specs
    // by poolOptions.forks.singleFork), so the project pins it explicitly.
    expect(serial.pool).toBe("forks");
    expect(serial.poolOptions?.forks?.singleFork).toBe(true);
    // The execArgv suppression is POOL-WIDE: the forks pool is created once
    // from the ROOT config, so the serial wave's fork inherits the root
    // poolOptions.forks.execArgv (F-018's warning suppression) — pinned here
    // so a root change that drops it fails this guard too.
    const rootForks = (
      config as unknown as {
        test?: {
          poolOptions?: { forks?: { execArgv?: string[] } };
        };
      }
    ).test?.poolOptions?.forks;
    expect(rootForks?.execArgv).toEqual([
      "--disable-warning=ExperimentalWarning",
    ]);
  });

  it("the rest of the suite stays parallel: the unit project keeps vitest's default include and never runs the serial file", () => {
    const unit = projects.find((project) => project.name === "unit");
    expect(unit, "the unit project exists").toBeDefined();
    // Parity with the pre-split gate: the unit project's include is exactly
    // vitest's default pattern, so no other test file silently drops out.
    expect(unit!.include).toEqual(configDefaults.include);
    // No double-run: the serial file is excluded from the parallel project.
    expect(unit!.exclude).toContain(SERIAL_FILE);
    expect(serialProjects).toHaveLength(1);
  });
});
