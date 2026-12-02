import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "devteam/", "coverage/"] },
  ...tseslint.configs.recommended,
  // F-041 (PROP-23, 2026-12-03): line-budget guard. Test suites are exempt
  // (their length tracks scenarios, not complexity); the split seam modules
  // and the remaining over-limit files (see their dated disable allowances)
  // set the working ceiling.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    rules: {
      "max-lines": ["error", { max: 700 }],
    },
  },
);
