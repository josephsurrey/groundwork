import { defineConfig } from "vitest/config";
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
      reporter: ["text", "html"],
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
      },
    },
  },
});
