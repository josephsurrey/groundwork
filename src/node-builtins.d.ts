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
  /** Overload for binary reads (no encoding) — F-034 plugin hashes assets. */
  export function readFileSync(path: URL | string): Uint8Array;
  export function existsSync(path: URL | string): boolean;
}

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: "sha256"): Hash;
}

declare module "node:path" {
  export function join(...segments: string[]): string;
}

declare module "node:url" {
  export function fileURLToPath(url: URL | string): string;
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
