import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    poolOptions: {
      // F-018 (2026-12-01): every test fork that touches `localStorage`
      // (Node's experimental global) emits an ExperimentalWarning block into
      // `pnpm test` output. This flag suppresses ONLY the ExperimentalWarning
      // class (filtered form, Node >= 21.3) — other warnings still print —
      // so test-gate context stays clean without blanket-silencing.
      forks: {
        execArgv: ["--no-warnings=ExperimentalWarning"],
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
