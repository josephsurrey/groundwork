import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    // The dev team's working tree and sub-repos are separate checkouts with
    // their own dependencies; their suites run in devteam/worktree via
    // `pnpm gates`. Without this exclusion root `vitest run` crawls them and
    // fails to resolve their imports against the root node_modules.
    exclude: [...configDefaults.exclude, "devteam/worktree/**", "devteam/e2e/**", "devteam/workspace/**", "devteam/state/**"],
  },
});
