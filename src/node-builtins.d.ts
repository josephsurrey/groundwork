// Minimal ambient declarations for the Node builtins used by test-only code.
// The repo deliberately does not ship @types/node (the browser bundle never
// imports Node builtins; tsconfig types are ["vite/client"]), so these declare
// exactly the surface the tests use — nothing more.
declare module "node:fs" {
  export function readFileSync(path: URL | string, encoding: "utf8"): string;
}
