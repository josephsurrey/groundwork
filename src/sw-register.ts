/**
 * F-034 service worker registration (§7.9): production builds register
 * ./sw.js after the load event so the offline shell never competes with the
 * first render. Safe in every environment the team runs: `import.meta.env.
 * PROD` is false under vitest and the dev server, and a missing
 * `navigator.serviceWorker` (node, jsdom, older engines) is a no-op — never
 * an error. Registration failure is swallowed as a warning: a refused or
 * unsupported worker degrades to plain online behavior, which is exactly
 * what the app did before F-034.
 */

export type SwRegisterOptions = {
  /** Defaults to the real build mode (import.meta.env.PROD). */
  prod?: boolean;
  /** Defaults to navigator.serviceWorker; pass null to simulate absence. */
  serviceWorker?: Pick<ServiceWorkerContainer, "register"> | null;
  /** Defaults to window; the load-event target. */
  target?: { addEventListener: (type: "load", listener: () => void) => void } | null;
};

export const SW_SCRIPT_URL = "./sw.js";

export function registerServiceWorker(options: SwRegisterOptions = {}): void {
  const prod = options.prod ?? import.meta.env.PROD;
  const serviceWorker =
    options.serviceWorker ??
    (typeof navigator === "undefined" ? undefined : navigator.serviceWorker);
  const target =
    options.target ?? (typeof window === "undefined" ? undefined : window);
  if (!prod || !serviceWorker || !target) return;

  target.addEventListener("load", () => {
    serviceWorker.register(SW_SCRIPT_URL).catch((error: unknown) => {
      console.warn("[groundwork] service worker registration failed", error);
    });
  });
}
