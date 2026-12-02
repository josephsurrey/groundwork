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
      provider: "v8",
      reporter: ["text", "html"],
      // The v8 HTML reporter writes PNG assets (favicon, sort arrow) next to
      // the report. node_modules/ is gitignored AND skipped by the text-only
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
        // Measured baseline (2026-11-30, F-015): 95.79% lines across src/**,
        // floored to 95. See docs/coverage-baseline.md for the per-file table.
        lines: 95,
      },
    },
  },
});
