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
  // F-052: the gate-overlap sandbox test builds temp sandboxes on disk.
  export function mkdirSync(path: URL | string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function rmSync(
    path: URL | string,
    options: { recursive?: boolean; force?: boolean },
  ): void;
  export function writeFileSync(path: URL | string, data: string, encoding?: "utf8"): void;
}

declare module "node:os" {
  // F-052: the gate-overlap sandbox test roots its temp dirs here.
  export function tmpdir(): string;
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
  // F-052: the gate-overlap sandbox test joins the child PATH.
  export const delimiter: string;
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
    options: {
      encoding: "utf8";
      timeout?: number;
      // F-052: the gate-overlap sandbox test spawns the copied gate-all.mjs
      // with a cwd and a stubbed child environment.
      cwd?: string;
      env?: Record<string, string | undefined>;
      windowsHide?: boolean;
    },
  ): SpawnSyncResult;
}

// F-052: the gate-overlap sandbox test derives the child environment from the
// current one (the stub-pnpm PATH shim). Nothing else in src reads process.
declare namespace NodeJS {
  interface ProcessEnv {
    [key: string]: string | undefined;
  }
}
declare const process: {
  env: NodeJS.ProcessEnv;
};
