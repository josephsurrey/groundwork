// Minimal ambient declarations for the Node builtins used by test-only code.
// The repo deliberately does not ship @types/node (the browser bundle never
// imports Node builtins; tsconfig types are ["vite/client"]), so these declare
// exactly the surface the tests use — nothing more.
declare module "node:fs" {
  export function readFileSync(path: URL | string, encoding: "utf8"): string;
  export interface Dirent {
    readonly name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  export function readdirSync(
    path: URL | string,
    options: { withFileTypes: true },
  ): Dirent[];
}

declare module "node:child_process" {
  export interface SpawnSyncResult {
    /** Exit code; null when the process timed out or failed to spawn. */
    status: number | null;
    stdout: string;
    stderr: string;
  }
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { encoding: "utf8"; timeout?: number },
  ): SpawnSyncResult;
}
