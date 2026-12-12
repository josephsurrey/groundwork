/**
 * F-034 service worker: the offline app shell (§7.9).
 *
 * The SW entry (src/sw.ts) is an extra Vite build input; this module holds
 * its testable logic. Everything here runs in the service worker global
 * scope: data/API traffic is NEVER cached or served from cache — offline
 * data handling is the F-033 outbox's job at the data seam, never HTTP
 * caching (spec). Cross-origin responses (the Supabase endpoints) are
 * excluded outright; same-origin API-shaped paths are excluded too, as
 * defense in depth for a co-hosted backend.
 */

/** Same-origin path prefixes that are data/API traffic, never shell assets. */
const EXCLUDED_PATHS: ReadonlySet<string> = new Set([
  "rest",
  "auth",
  "functions",
  "realtime",
  "storage",
]);

export function isExcludedRequestUrl(url: URL, origin: string): boolean {
  if (url.origin !== origin) return true; // cross-origin: never cached, never served from cache
  const firstSegment = url.pathname.split("/")[1] ?? "";
  return EXCLUDED_PATHS.has(firstSegment);
}

/** Hashed build assets are immutable: cache-first is always correct. */
export function isBuildAssetPath(pathname: string): boolean {
  return pathname.startsWith("/assets/");
}

export async function cacheFirst(
  request: Request,
  cacheName: string,
): Promise<Response> {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;
  return fetch(request);
}

/**
 * Store a response whose bytes are exactly what will be served. A fetched
 * response can reach the worker with `content-encoding: gzip` still in its
 * headers while its body stream has already been content-decoded (the HTTP
 * cache reconstructs a revalidated 304 against the encoded entry); serving
 * that stored response offline makes the renderer gunzip plain bytes and the
 * asset fails. `Vary: Origin` (which the static server sends on every
 * response) is dropped too: parser-initiated module/CSS requests are
 * cors-mode and carry an Origin header while cached-install and offline
 * no-cors requests carry none, so honoring Vary would make entries
 * unmatchable across the two — and it protects nothing here, because Cache
 * Storage is origin-partitioned and cross-origin traffic is excluded
 * outright. Rebuild without content transfer metadata so the cache never
 * stores a lie about its body or its matchability.
 */
export async function normalizeStoredResponse(
  response: Response,
): Promise<Response> {
  const body = await response.arrayBuffer();
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("vary");
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Navigation requests: network-first with cache fallback, so an installed
 * shell still opens offline. Only same-origin basic responses are written to
 * the cache (never opaque cross-origin bodies). When both network and cache
 * fail the navigation rejects — the browser error page is the honest outcome
 * (a first-ever visit with nothing cached must not fake functionality).
 */
export async function networkFirstNavigation(
  request: Request,
  cacheName: string,
  fallbackUrl: string,
): Promise<Response> {
  const cache = await caches.open(cacheName);
  try {
    const fresh = await fetch(request);
    if (fresh.ok && fresh.type === "basic") {
      await cache.put(request, await normalizeStoredResponse(fresh.clone()));
    }
    return fresh;
  } catch (networkError) {
    const cached =
      (await cache.match(request)) ?? (await cache.match(fallbackUrl));
    if (cached) return cached;
    throw networkError;
  }
}

/**
 * Minimal worker-environment types. The service worker scope types
 * (ServiceWorkerGlobalScope, FetchEvent, ExtendableEvent) live in the
 * WebWorker lib, which cannot be combined with the DOM lib in one program —
 * so this module declares the slivers it needs, and both the real worker
 * (src/sw.ts) and the unit tests hand over a compatible scope object.
 */
export type SwExtendableEvent = {
  waitUntil: (promise: Promise<unknown>) => void;
};

export type SwFetchEvent = {
  request: Request;
  respondWith: (response: Promise<Response> | Response) => void;
};

/**
 * F-076 push events (the same minimal-sliver approach): the push payload
 * arrives as event data text (the send-path's JSON), and a click carries
 * the notification's data bag back to the worker.
 */
export type SwPushEvent = {
  data: { text(): Promise<string> } | null;
  waitUntil: (promise: Promise<unknown>) => void;
};

export type SwNotificationClickEvent = {
  notification: { close(): void; data?: unknown };
  waitUntil: (promise: Promise<unknown>) => void;
};

/** The window-client sliver notificationclick steers (focus/navigate). */
export interface SwClientWindow {
  url: string;
  focus(): Promise<unknown>;
  navigate?(url: string): Promise<unknown>;
}

export interface SwScope {
  addEventListener(
    type: "install",
    listener: (event: SwExtendableEvent) => void,
  ): void;
  addEventListener(
    type: "activate",
    listener: (event: SwExtendableEvent) => void,
  ): void;
  addEventListener(
    type: "fetch",
    listener: (event: SwFetchEvent) => void,
  ): void;
  addEventListener(
    type: "push",
    listener: (event: SwPushEvent) => void,
  ): void;
  addEventListener(
    type: "notificationclick",
    listener: (event: SwNotificationClickEvent) => void,
  ): void;
  skipWaiting(): Promise<void>;
  registration: {
    showNotification(
      title: string,
      options?: NotificationOptions,
    ): Promise<void>;
  };
  clients: {
    claim(): Promise<unknown>;
    matchAll(options?: {
      type?: string;
      includeUncontrolled?: boolean;
    }): Promise<SwClientWindow[]>;
    openWindow(url: string): Promise<unknown>;
  };
  location: { origin: string };
}

/** F-076 deliverable 1: the notification shape the SW renders. */
export interface PushNotificationShape {
  title: string;
  options: {
    body: string;
    /** One notification per task: a newer send replaces the stale one. */
    tag: string;
    data: { taskId: string | null; route: string };
  };
}

const PUSH_FALLBACK_TITLE = "Groundwork";
const PUSH_FALLBACK_BODY = "New update from Groundwork";

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/**
 * Only same-origin hash routes may be opened from a notification click —
 * a push payload can never steer the worker off-origin (the sw-core
 * exclusion rule's client-side twin). Anything else falls back to the root.
 */
export function sanitizePushRoute(route: string): string {
  return route.startsWith("#/") ? route : "#/";
}

/** The URL a notification click navigates to (same-origin only). */
export function pushClickTargetUrl(route: string, origin: string): string {
  return new URL(sanitizePushRoute(route), origin).href;
}

/**
 * F-076 deliverable 1 (pure, unit-tested without a browser): shapes a push
 * payload into notification options. The payload is untrusted JSON from the
 * push service — any malformed input (bad JSON, wrong types, empty strings)
 * yields the safe fallback options and NEVER throws.
 */
export function pushPayloadToNotification(raw: unknown): PushNotificationShape {
  let payload: unknown = raw;
  if (typeof raw === "string") {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null; // malformed JSON → the safe fallback below
    }
  }
  const record =
    payload !== null && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  const title = asNonEmptyString(record.title) ?? PUSH_FALLBACK_TITLE;
  const body = asNonEmptyString(record.body) ?? PUSH_FALLBACK_BODY;
  const taskId = asNonEmptyString(record.taskId);
  const route = asNonEmptyString(record.route) ?? "#/";
  return {
    title,
    options: {
      body,
      tag: taskId ?? "groundwork",
      data: { taskId, route: sanitizePushRoute(route) },
    },
  };
}

export function bindServiceWorker(
  self: SwScope,
  { cacheName, precache }: { cacheName: string; precache: string[] },
): void {
  const fallbackUrl = precache[0] ?? "./";

  self.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(cacheName);
        // Fetch each entry explicitly rather than cache.addAll: same-origin
        // mode keeps the Origin header out of the stored request (the server
        // otherwise answers with Vary: Origin, which offline no-cors
        // subresource requests can never match), and cache: "reload" bypasses
        // the HTTP cache so the SW cache is fed by the origin itself.
        for (const entry of precache) {
          const request = new Request(new URL(entry, self.location.origin), {
            mode: "same-origin",
          });
          const fresh = await fetch(request, { cache: "reload" });
          if (!fresh.ok) {
            throw new Error(
              `Precache fetch failed for ${entry}: ${fresh.status}`,
            );
          }
          await cache.put(request, await normalizeStoredResponse(fresh));
        }
        await self.skipWaiting();
      })(),
    );
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        for (const name of await caches.keys()) {
          if (name !== cacheName) await caches.delete(name);
        }
        await self.clients.claim();
      })(),
    );
  });

  self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return;
    }
    if (isExcludedRequestUrl(url, self.location.origin)) return;
    if (request.mode === "navigate") {
      event.respondWith(networkFirstNavigation(request, cacheName, fallbackUrl));
      return;
    }
    if (isBuildAssetPath(url.pathname) || precache.includes(url.href) || precache.includes(url.pathname)) {
      event.respondWith(cacheFirst(request, cacheName));
    }
    // Anything else: default network behavior — never cached.
  });

  // F-076 deliverable 1 (§7.10(b)): a push renders a notification from the
  // send-path's JSON payload, shaped by the pure function above.
  self.addEventListener("push", (event) => {
    event.waitUntil(
      (async () => {
        const raw = event.data === null
          ? null
          : await event.data.text().catch(() => null);
        const shape = pushPayloadToNotification(raw);
        await self.registration.showNotification(shape.title, shape.options);
      })(),
    );
  });

  // F-076 deliverable 1: a click focuses an existing window (steering it to
  // the task route when it is somewhere else) or opens one at that route.
  self.addEventListener("notificationclick", (event) => {
    event.waitUntil(
      (async () => {
        event.notification.close();
        const data =
          event.notification.data !== null &&
          typeof event.notification.data === "object"
            ? (event.notification.data as Record<string, unknown>)
            : {};
        const route = asNonEmptyString(data.route) ?? "#/";
        const target = pushClickTargetUrl(route, self.location.origin);
        const windows = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        const existing = windows[0];
        if (existing !== undefined) {
          await existing.focus();
          if (existing.url !== target && existing.navigate !== undefined) {
            await existing.navigate(target);
          }
          return;
        }
        await self.clients.openWindow(target);
      })(),
    );
  });
}
