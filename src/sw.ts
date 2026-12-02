/**
 * F-034 service worker entry: the offline app shell (§7.9).
 *
 * Built as an extra Vite rollup input (rollupOptions.input.sw in
 * vite.config.ts) emitting dist/sw.js — a classic script with no exports, so
 * registration needs no `{ type: "module" }` and works on every field phone
 * engine the team supports. The two placeholder literals below are replaced
 * in the emitted chunk by scripts/vite-plugin-sw.mjs with the build's
 * precache manifest; being plain string literals they survive minification
 * verbatim and stay inert defaults in every non-build context (vitest, dev
 * server — the bootstrap guard below binds nothing there).
 */
import { SwScope, bindServiceWorker } from "./sw-core";

/** Versioned cache name, e.g. "groundwork-shell-9f2c1a4b7d33". Every content
 * change produces a new name; old caches are deleted on activate. */
const CACHE_NAME = "__GW_SW_CACHE_NAME__";

/** Precache manifest: the app shell document ("/") first — it is the
 * navigation fallback — then the PWA manifest and every hashed build asset. */
const PRECACHE_URLS: string[] = ["__GW_SW_PRECACHE_URLS__"];

// Bind only in a real service worker global scope. Importing this module
// under vitest (node) or jsdom must stay inert: `self` is undefined in node,
// and jsdom's window is not a ServiceWorkerGlobalScope.
if (
  typeof self !== "undefined" &&
  self.constructor?.name === "ServiceWorkerGlobalScope"
) {
  bindServiceWorker(self as unknown as SwScope, {
    cacheName: CACHE_NAME,
    precache: PRECACHE_URLS,
  });
}
