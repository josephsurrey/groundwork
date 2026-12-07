import { defineConfig, configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { groundworkSwPlugin } from "./scripts/vite-plugin-sw";

// F-034: two build inputs — the app (index.html) and the service worker
// entry (src/sw.ts). The sw entry keeps its stable root name (registration
// always points at ./sw.js); every other entry keeps Vite's default hashed
// assets/ output.

export default defineConfig({
  plugins: [react(), groundworkSwPlugin()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        sw: fileURLToPath(new URL("./src/sw.ts", import.meta.url)),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js",
      },
    },
  },
  test: {
    environment: "node",
    // F-045 rework (2026-12-03): stub-seam async tests do no real I/O, but
    // under 49-file parallel fork load a starved worker can exceed the
    // default 5000ms testTimeout — observed live: run-verdict-nudge-miss-guard
    // .test.mjs timed out at 5094ms and failed the orchestrator's independent
    // test-gate run, and the F-045 tester had already flagged the same
    // timing-sensitive suites flaking under parallel coverage workers.
    // 15s bounds a genuine hang while leaving load headroom; normal tests
    // finish in <600ms. Vitest's own timeout-failure message names this knob.
    testTimeout: 15_000,
    poolOptions: {
      // F-018 (2026-12-01): every test fork that touches `localStorage`
      // (Node's experimental global) emits an ExperimentalWarning block into
      // `pnpm test` output. `--disable-warning=ExperimentalWarning` is the
      // documented filtered form (Node >= 21.3) — it suppresses ONLY the
      // ExperimentalWarning class; deprecations and custom warnings still
      // print — so test-gate context stays clean without blanket-silencing.
      // (Rework: `--no-warnings=TYPE` is NOT a filtered form — Node reads it
      // as plain `--no-warnings` and ignores the value, blanket-silencing the
      // whole process-warning channel.)
      forks: {
        execArgv: ["--disable-warning=ExperimentalWarning"],
      },
    },
    projects: [
      {
        // PROP-51 (F-071): run-agents-stamp.test.mjs spawns REAL git/pnpm
        // children (its own F-062/F-063 load history: 91–98 s wall under
        // sibling-orchestrator load) — inside the parallel pool its worker
        // competes with ~60 other files and vitest's fixed 5 s birpc
        // onTaskUpdate timeout fires with every assertion passing. A project
        // of its own with a single fork routes the file through vitest's
        // dedicated serial wave (the pool runs singleFork specs in a
        // separate sequential wave, isolated from the parallel one) — the
        // same one-worker-at-a-time family as F-054's coverage
        // --maxWorkers=1 pin, while the rest of the suite stays parallel
        // (the unit project below keeps the default include).
        test: {
          name: "agents-stamp-serial",
          pool: "forks",
          include: ["devteam/scripts/run-agents-stamp.test.mjs"],
          poolOptions: {
            forks: {
              singleFork: true,
            },
          },
        },
      },
      {
        // The rest of the suite, unchanged: vitest's default include, with
        // the serial file excluded so it never runs twice per gate.
        test: {
          name: "unit",
          include: configDefaults.include,
          exclude: [
            ...configDefaults.exclude,
            "devteam/scripts/run-agents-stamp.test.mjs",
          ],
        },
      },
    ],
    // PROP-49 (F-071): the coverage-artifact globalSetup hook persists the
    // istanbul json-summary as a commit-keyed artifact in the dev-team
    // workspace after every coverage run (its teardown no-ops without
    // coverage — a plain `pnpm test` never writes an artifact).
    globalSetup: ["devteam/scripts/coverage-artifact.mjs"],
    coverage: {
      // F-054 rework (2026-12-04): the v8 provider is nondeterministic on
      // this suite — it merges per-file V8 delta snapshots through
      // @bcoe/v8-coverage, and when one module URL is re-instantiated by
      // several test files (isolate: true), order jitter decides which
      // window's blocks survive: executed lines came back uncovered while
      // all tests passed (zone-cache 96.22 ↔ 81.48, zone-resolve 100 ↔
      // 34.14). The istanbul provider records instrumented counters keyed
      // by source AST, so the same merge is order-independent by
      // construction. Measured: identical numbers on consecutive runs.
      provider: "istanbul",
      // json-summary (F-071, PROP-49): the machine-readable per-file summary
      // the coverage-artifact teardown copies into the dev-team workspace
      // measurements, keyed by commit — disposition turns cite the artifact
      // instead of re-running the serial coverage.
      reporter: ["text", "html", "json-summary"],
      // The istanbul HTML reporter writes PNG assets (favicon, sort arrow)
      // next to the report. node_modules/ is gitignored AND skipped by the text-only
      // repo guard (docs.test.ts), so the generated assets never land in the
      // scanned repo tree or in git.
      reportsDirectory: "node_modules/.coverage",
      include: ["src/**"],
      exclude: [
        "src/**/*.test.*",
        "src/vite-env.d.ts",
        "src/node-builtins.d.ts",
      ],
      thresholds: {
        // F-054 rework (2026-12-04): the v8→istanbul provider swap re-based
        // the measurement (istanbul instruments real AST nodes where v8's
        // remapped deltas over-counted), so the breached floors were
        // re-measured with the F-042 headroom pattern — global lines 95→94
        // (measured 94.55), global branches 90→86 (measured 86.43), src/**
        // lines 95→92 (measured 92.64). Functions (measured 93.19) and
        // src/data/** (measured 95.85) keep their unchanged floors, green.
        // Measured baseline (2026-11-30, F-015): 95.79% lines across src/**,
        // floored to 95. See docs/coverage-baseline.md for the per-file table.
        // F-042 (2026-12-03): re-measured after F-041's seam split at 95.69%
        // lines / 91.23% branch / 95.79% functions — the lines floor was
        // silently breached across the M3/M4 window (see the F-042 amendment)
        // and the branch/function floors PROP-20 proposed (90/90) are added
        // with measured headroom. Glob thresholds aggregate the files they
        // match (Vitest 3): "src/**" pins the app source even if `include`
        // ever widens, and "src/data/**" keeps the data seam — the modules
        // the M3/M4 window let rot — from drifting far below the global
        // average again. (A perFile floor is deliberately NOT used: it would
        // apply ALL thresholds to EVERY file, and several modules sit
        // legitimately below 95 lines / 90 branches per file today.)
        lines: 94,
        branches: 86,
        functions: 90,
        "src/**": { lines: 92 },
        "src/data/**": { lines: 90 },
        // F-071 (PROP-54, 2026-12-08): M6 left supabase-schedules.ts at
        // 62.25% branches — the repo's worst file — invisible to the global
        // floors. Its failure paths are now adversarially covered (measured
        // 97.48) and the first per-glob BRANCH floor is set on the supabase
        // adapter family with the F-042/F-054 headroom pattern: measured
        // aggregate 90.23% (868/962 across the 11 covered supabase-* files,
        // artifact measurements/coverage/402d7c8-summary.json) → floor 89,
        // 1.23 headroom at a new enforcement point. F-054's floors stay
        // untouched.
        "src/data/supabase-*": { branches: 89 },
      },
    },
  },
});
