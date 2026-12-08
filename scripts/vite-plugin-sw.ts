/**
 * F-034 build plugin: turns the extra `sw` Vite entry (src/sw.ts) into a
 * real precache manifest (dist/sw.js).
 *
 * Hand-rolled generator rather than vite-plugin-pwa/workbox (spec §11
 * "lean"): zero new runtime dependencies, and full control over the one rule
 * that matters most here — data/API traffic is never cached (offline data
 * handling is the F-033 outbox's remit, §7.9). The plugin only (a) computes
 * the versioned cache name from the emitted file manifest + public files and
 * (b) rewrites the two placeholder literals in the bundled sw chunk
 * (placeholders are plain string literals, so they survive esbuild
 * minification verbatim and the replacement is deterministic).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

export const CACHE_NAME_PLACEHOLDER = "__GW_SW_CACHE_NAME__";
export const PRECACHE_URLS_PLACEHOLDER = "__GW_SW_PRECACHE_URLS__";

/** The SW entry's output name — pinned by the entryFileNames override in
 * vite.config.ts; registration always points at "./sw.js". */
export const SW_FILE_NAME = "sw.js";

export type PrecachePlan = {
  /** Versioned cache name; a content change yields a new name. */
  cacheName: string;
  /** Root-relative URLs, the shell document "/" first (navigation fallback). */
  urls: string[];
};

/**
 * Pure planner for the precache manifest. `emitted` maps bundle file names to
 * their emitted content (chunk code / asset source); `publicFiles` maps
 * public/ files (root-relative, forward-slash) to their content. index.html
 * is hashed but not precached under its own name — the "/" document entry
 * covers it (navigations request "/", never "/index.html").
 */
export function buildPrecachePlan(
  emitted: ReadonlyArray<{ fileName: string; content: string | Uint8Array }>,
  publicFiles: ReadonlyArray<{ fileName: string; content: string | Uint8Array }>,
): PrecachePlan {
  const urls: string[] = ["/"];
  const hash = createHash("sha256");
  for (const file of [...emitted, ...publicFiles]) {
    if (file.fileName === SW_FILE_NAME) continue; // would be circular (contains the cache name)
    hash.update(file.fileName);
    hash.update("\u0000");
    hash.update(file.content);
    hash.update("\u0001");
    if (file.fileName !== "index.html") urls.push(`/${file.fileName}`);
  }
  return {
    cacheName: `groundwork-shell-${hash.digest("hex").slice(0, 12)}`,
    urls,
  };
}

/**
 * F-072 (PROP-46): build-time check that every async (dynamic-entry) chunk
 * made it into the precache manifest — the silent M4 regression this feature
 * must not introduce (an offline hash-navigation to the map screen would
 * fetch a chunk the SW never cached and fail dead, §7.9). The planner already
 * covers every emitted file; this guard pins that invariant at the build site
 * and fails the build loudly if it ever drifts.
 */
export function assertAsyncChunksPrecached(
  plan: PrecachePlan,
  dynamicEntryFileNames: ReadonlyArray<string>,
): void {
  for (const fileName of dynamicEntryFileNames) {
    if (!plan.urls.includes(`/${fileName}`)) {
      throw new Error(
        `groundwork-sw: async chunk ${fileName} is missing from the precache manifest — offline navigation to it would fail (§7.9)`,
      );
    }
  }
}

/**
 * Rewrites the two placeholder literals in the bundled sw chunk source.
 * Throws when a marker is missing or occurs more than once — a drifted
 * entry file must fail the build loudly, not ship a SW with placeholder
 * values (an install-time addAll of the literal string would 404).
 */
export function applyPrecachePlaceholders(
  swCode: string,
  plan: PrecachePlan,
): string {
  const cacheNameMarker = JSON.stringify(CACHE_NAME_PLACEHOLDER);
  const urlsMarker = JSON.stringify([PRECACHE_URLS_PLACEHOLDER]);
  for (const marker of [cacheNameMarker, urlsMarker]) {
    const first = swCode.indexOf(marker);
    if (first < 0) {
      throw new Error(
        `groundwork-sw: placeholder ${marker} not found in the bundled ${SW_FILE_NAME} chunk`,
      );
    }
    if (swCode.indexOf(marker, first + 1) >= 0) {
      throw new Error(
        `groundwork-sw: placeholder ${marker} occurs more than once in the bundled ${SW_FILE_NAME} chunk`,
      );
    }
  }
  return swCode
    .replace(cacheNameMarker, JSON.stringify(plan.cacheName))
    .replace(urlsMarker, JSON.stringify(plan.urls));
}

/** public/ files that ship in dist/ verbatim (PWA manifest today; icons if
 * ever added), root-relative with forward slashes, sorted. */
function walkPublicFiles(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...walkPublicFiles(join(dir, entry.name), rel));
    } else {
      found.push(rel);
    }
  }
  return found.sort();
}

export function groundworkSwPlugin(): Plugin {
  let publicDir = "public";
  return {
    name: "groundwork-sw",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    generateBundle(_, bundle) {
      const emitted: Array<{ fileName: string; content: string | Uint8Array }> =
        [];
      for (const file of Object.values(bundle)) {
        emitted.push({
          fileName: file.fileName,
          content: file.type === "chunk" ? file.code : file.source,
        });
      }
      const publicFiles = walkPublicFiles(publicDir).map((fileName) => ({
        fileName,
        content: readFileSync(join(publicDir, fileName)),
      }));
      const plan = buildPrecachePlan(emitted, publicFiles);
      // F-072: the async chunk(s) must ride the precache (AC 3) — the
      // planner's all-emitted-files invariant, checked against the real
      // bundle's dynamic entries so a drift fails the build loudly.
      assertAsyncChunksPrecached(
        plan,
        Object.values(bundle).flatMap((file) =>
          file.type === "chunk" && file.isDynamicEntry ? [file.fileName] : [],
        ),
      );
      const swChunk = Object.values(bundle).find(
        (file): file is Extract<(typeof bundle)[string], { type: "chunk" }> =>
          file.type === "chunk" && file.fileName === SW_FILE_NAME,
      );
      if (!swChunk) {
        throw new Error(
          `groundwork-sw: no ${SW_FILE_NAME} chunk in the bundle — is rollupOptions.input.sw wired in vite.config.ts?`,
        );
      }
      swChunk.code = applyPrecachePlaceholders(swChunk.code, plan);
    },
  };
}
