import { describe, expect, it, vi } from "vitest";
import {
  SwScope,
  bindServiceWorker,
  cacheFirst,
  isBuildAssetPath,
  isExcludedRequestUrl,
  networkFirstNavigation,
  normalizeStoredResponse,
  pushClickTargetUrl,
  pushPayloadToNotification,
  sanitizePushRoute,
} from "./sw-core";

// F-034: unit behavior tests for the service worker body (src/sw-core.ts).
// The worker logic is exercised through a fake ServiceWorkerGlobalScope and
// fake CacheStorage globals — no real worker environment is needed, so this
// suite runs in the node default environment (F-029 scoping).

const ORIGIN = "http://127.0.0.1:4173";
const CACHE_NAME = "groundwork-shell-test0001";
/** The real Cache API resolves relative keys against the SW script URL. */
const SW_SCRIPT_LOCATION = `${ORIGIN}/sw.js`;

type FakeResponse = {
  ok: boolean;
  type: "basic" | "cors" | "opaque";
  url?: string;
  headers: Headers;
  status?: number;
  statusText?: string;
  arrayBuffer: () => Promise<ArrayBuffer>;
  clone: () => FakeResponse;
};

function makeResponse(
  url: string,
  { ok = true, type = "basic" as FakeResponse["type"] } = {},
): FakeResponse {
  const response: FakeResponse = {
    ok,
    type,
    url,
    headers: new Headers(),
    status: ok ? 200 : 404,
    statusText: ok ? "OK" : "Not Found",
    arrayBuffer: async () => new TextEncoder().encode("body").buffer,
    clone: () => response,
  };
  return response;
}

/** CacheStorage fake: named caches of url-keyed entries, with the real API's
 * relative-key resolution against the SW script location. */
function makeCacheStorage(initial: Record<string, string[]> = {}) {
  const caches = new Map<string, Map<string, unknown>>();
  const resolveKey = (input: string | { url: string }): string =>
    typeof input === "string"
      ? new URL(input, SW_SCRIPT_LOCATION).href
      : input.url;
  for (const [name, urls] of Object.entries(initial)) {
    caches.set(
      name,
      new Map(
        urls.map((url) => [new URL(url, SW_SCRIPT_LOCATION).href, makeResponse(url)]),
      ),
    );
  }
  const storage = {
    match: async (
      request: string | { url: string },
      options?: { cacheName?: string },
    ) => {
      const name = options?.cacheName ?? CACHE_NAME;
      return caches.get(name)?.get(resolveKey(request));
    },
    open: vi.fn(async (name: string) => {
      let cache = caches.get(name);
      if (!cache) {
        cache = new Map();
        caches.set(name, cache);
      }
      return {
        match: async (request: string | { url: string }) =>
          caches.get(name)?.get(resolveKey(request)),
        put: async (request: { url: string }, response: unknown) => {
          cache?.set(resolveKey(request), response);
        },
        addAll: async (urls: string[]) => {
          for (const url of urls) cache?.set(resolveKey(url), makeResponse(url));
        },
        keys: async () => [...(cache?.keys() ?? [])].map((url) => ({ url })),
      };
    }),
    keys: vi.fn(async () => [...caches.keys()]),
    delete: vi.fn(async (name: string) => caches.delete(name)),
  };
  return { storage, caches };
}

function makeHost(origin = ORIGIN) {
  const handlers = new Map<string, (event: unknown) => void>();
  const host = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      handlers.set(type, listener);
    },
    skipWaiting: vi.fn(async () => undefined),
    // F-076: the push events render through registration.showNotification
    // and steer window clients (matchAll/openWindow) — mocks per test.
    registration: { showNotification: vi.fn(async () => undefined) },
    clients: {
      claim: vi.fn(async () => undefined),
      matchAll: vi.fn(async () => []),
      openWindow: vi.fn(async () => undefined),
    },
    location: { origin },
  };
  return { host, handlers };
}

/** Fires `type` on the registered handler and awaits any waitUntil work. */
async function fire(
  handlers: Map<string, (event: unknown) => void>,
  type: "install" | "activate",
) {
  const pending: Array<Promise<unknown>> = [];
  handlers.get(type)?.({
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  });
  await Promise.all(pending);
}

function makeFetchEvent(
  request: { method: string; mode: string; url: string },
  respondWith: (promise: Promise<unknown>) => void,
) {
  return { request, respondWith };
}

async function invokeFetch(
  handlers: Map<string, (event: unknown) => void>,
  request: { method: string; mode: string; url: string },
): Promise<{ intercepted: boolean; result?: unknown }> {
  let intercepted = false;
  let result: Promise<unknown> | undefined;
  handlers.get("fetch")?.(makeFetchEvent(request, (promise) => {
    intercepted = true;
    result = promise;
  }));
  return { intercepted, result: result ? await result : undefined };
}

describe("sw-core request classification (F-034)", () => {
  it("excludes cross-origin URLs outright (Supabase endpoints are never cached or served from cache)", () => {
    expect(
      isExcludedRequestUrl(
        new URL("https://abc123.supabase.co/rest/v1/tasks"),
        ORIGIN,
      ),
    ).toBe(true);
  });

  it("excludes same-origin API-shaped paths as defense in depth for a co-hosted backend", () => {
    for (const path of [
      "/rest/v1/tasks",
      "/auth/v1/token",
      "/functions/v1/create-staff",
      "/realtime/v1/websocket",
      "/storage/v1/object/task-photos/x.png",
    ]) {
      expect(isExcludedRequestUrl(new URL(`${ORIGIN}${path}`), ORIGIN)).toBe(
        true,
      );
    }
  });

  it("does not exclude the shell or hashed build assets", () => {
    expect(isExcludedRequestUrl(new URL(`${ORIGIN}/`), ORIGIN)).toBe(false);
    expect(
      isExcludedRequestUrl(new URL(`${ORIGIN}/assets/index-abc12345.js`), ORIGIN),
    ).toBe(false);
    expect(
      isExcludedRequestUrl(new URL(`${ORIGIN}/manifest.webmanifest`), ORIGIN),
    ).toBe(false);
  });

  it("treats only the hashed assets/ tree as immutable build assets", () => {
    expect(isBuildAssetPath("/assets/index-abc12345.js")).toBe(true);
    expect(isBuildAssetPath("/assets/index-abc12345.css")).toBe(true);
    expect(isBuildAssetPath("/")).toBe(false);
    expect(isBuildAssetPath("/assets")).toBe(false);
    expect(isBuildAssetPath("/assets-hostile/x.js")).toBe(false);
  });
});

describe("sw-core bindServiceWorker (F-034)", () => {
  it("install precaches the manifest into the versioned cache and skips waiting", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    const fetchSpy = vi.fn(
      async (...args: [RequestInfo | URL, RequestInit?]) =>
        makeResponse(String(args[0])),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/", "/assets/a.js"] },
    );
    await fire(handlers, "install");
    expect(storage.open).toHaveBeenCalledWith(CACHE_NAME);
    const cache = await storage.open(CACHE_NAME);
    expect((await cache.keys()).map((request) => request.url)).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/assets/a.js`,
    ]);
    // Same-origin + cache:"reload": no Origin header reaches the stored
    // request (a Vary: Origin response could never be matched by an offline
    // no-cors subresource) and the HTTP cache cannot poison the SW cache.
    const [firstInput, firstInit] = fetchSpy.mock.calls[0];
    expect(firstInit).toEqual({ cache: "reload" });
    expect(
      firstInput instanceof Request && firstInput.mode === "same-origin",
    ).toBe(true);
    expect(host.skipWaiting).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("activate deletes every cache except the current version and claims clients", async () => {
    const { storage } = makeCacheStorage({
      "groundwork-shell-old0001": ["/"],
      [CACHE_NAME]: ["/"],
    });
    vi.stubGlobal("caches", storage);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    await fire(handlers, "activate");
    expect(storage.keys).toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledWith("groundwork-shell-old0001");
    expect(storage.delete).not.toHaveBeenCalledWith(CACHE_NAME);
    expect(host.clients.claim).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("fetch: non-GET requests are never intercepted", async () => {
    const { storage } = makeCacheStorage({ [CACHE_NAME]: ["/"] });
    vi.stubGlobal("caches", storage);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    const outcome = await invokeFetch(handlers, {
      method: "POST",
      mode: "same-origin",
      url: `${ORIGIN}/`,
    });
    expect(outcome.intercepted).toBe(false);
    vi.unstubAllGlobals();
  });

  it("fetch: cross-origin and same-origin API paths fall through to the network (never cached, never served from cache)", async () => {
    const { storage } = makeCacheStorage({
      [CACHE_NAME]: ["https://abc123.supabase.co/rest/v1/tasks"],
    });
    vi.stubGlobal("caches", storage);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    for (const url of [
      "https://abc123.supabase.co/rest/v1/tasks",
      `${ORIGIN}/rest/v1/tasks`,
    ]) {
      const outcome = await invokeFetch(handlers, {
        method: "GET",
        mode: "cors",
        url,
      });
      expect(outcome.intercepted).toBe(false);
    }
    vi.unstubAllGlobals();
  });

  it("fetch: navigations are network-first and write the fresh same-origin shell into the cache", async () => {
    const { storage } = makeCacheStorage({ [CACHE_NAME]: ["/old-shell"] });
    vi.stubGlobal("caches", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => makeResponse(`${ORIGIN}/`)),
    );
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    const outcome = await invokeFetch(handlers, {
      method: "GET",
      mode: "navigate",
      url: `${ORIGIN}/`,
    });
    expect(outcome.intercepted).toBe(true);
    expect((outcome.result as FakeResponse).url).toBe(`${ORIGIN}/`);
    const cache = await storage.open(CACHE_NAME);
    expect((await cache.keys()).map((request) => request.url)).toContain(
      `${ORIGIN}/`,
    );
    vi.unstubAllGlobals();
  });

  it("fetch: an offline navigation falls back to the cached shell", async () => {
    const { storage } = makeCacheStorage({ [CACHE_NAME]: ["/"] });
    vi.stubGlobal("caches", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    const outcome = await invokeFetch(handlers, {
      method: "GET",
      mode: "navigate",
      url: `${ORIGIN}/`,
    });
    expect((outcome.result as FakeResponse).url).toBe("/");
    vi.unstubAllGlobals();
  });

  it("fetch: offline navigation with nothing cached rejects — no fake shell, the browser error is the honest outcome", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    await expect(
      invokeFetch(handlers, {
        method: "GET",
        mode: "navigate",
        url: `${ORIGIN}/`,
      }),
    ).rejects.toThrow("Failed to fetch");
    vi.unstubAllGlobals();
  });

  it("fetch: hashed assets are cache-first — a cache hit never touches the network", async () => {
    const { storage } = makeCacheStorage({
      [CACHE_NAME]: ["/assets/index-abc12345.js"],
    });
    vi.stubGlobal("caches", storage);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/assets/index-abc12345.js"] },
    );
    const outcome = await invokeFetch(handlers, {
      method: "GET",
      mode: "same-origin",
      url: `${ORIGIN}/assets/index-abc12345.js`,
    });
    expect((outcome.result as FakeResponse).url).toBe(
      "/assets/index-abc12345.js",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("fetch: non-hashed, non-precached same-origin requests fall through to the network untouched", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    const outcome = await invokeFetch(handlers, {
      method: "GET",
      mode: "same-origin",
      url: `${ORIGIN}/favicon.ico`,
    });
    expect(outcome.intercepted).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("sw-core cacheFirst (F-042)", () => {
  it("a cache miss falls through to the network (cache-first, not cache-only)", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    const network = makeResponse(`${ORIGIN}/assets/index-abc12345.js`);
    const fetchSpy = vi.fn(async () => network);
    vi.stubGlobal("fetch", fetchSpy);
    const request = new Request(`${ORIGIN}/assets/index-abc12345.js`);

    const served = await cacheFirst(request as unknown as Request, CACHE_NAME);

    expect(served).toBe(network);
    expect(fetchSpy).toHaveBeenCalledWith(request);
    vi.unstubAllGlobals();
  });
});

describe("sw-core bindServiceWorker failure paths (F-042)", () => {
  it("install fails loudly when a precache fetch is not ok (a half-installed shell never passes for installed)", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (...args: [RequestInfo | URL]) =>
        makeResponse(String(args[0] instanceof Request ? args[0].url : args[0]), {
          ok: !String(args[0] instanceof Request ? args[0].url : args[0]).endsWith(
            "/missing",
          ),
        }),
      ),
    );
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/", "/missing"] },
    );

    await expect(fire(handlers, "install")).rejects.toThrow(
      "Precache fetch failed for /missing: 404",
    );
    // Nothing was stored for the failed entry, and the worker never waits
    // past the failed precache.
    const cache = await storage.open(CACHE_NAME);
    expect((await cache.keys()).map((request) => request.url)).toEqual([
      `${ORIGIN}/`,
    ]);
    expect(host.skipWaiting).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("fetch: an unparseable request URL is never intercepted (the try/catch falls through)", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    const { host, handlers } = makeHost();
    bindServiceWorker(
      host as SwScope,
      { cacheName: CACHE_NAME, precache: ["/"] },
    );
    const outcome = await invokeFetch(handlers, {
      method: "GET",
      mode: "same-origin",
      url: "::not a url::",
    });

    expect(outcome.intercepted).toBe(false);
    vi.unstubAllGlobals();
  });

  it("fetch: an empty precache leaves only the './' fallback — an offline navigation with nothing cached rejects", async () => {
    // precache[0] is undefined, so the navigation fallback resolves './'
    // against the SW script location — nothing matches an empty cache.
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });

    await expect(
      invokeFetch(handlers, {
        method: "GET",
        mode: "navigate",
        url: `${ORIGIN}/`,
      }),
    ).rejects.toThrow("Failed to fetch");
    vi.unstubAllGlobals();
  });
});

describe("sw-core networkFirstNavigation (F-034)", () => {
  it("caches only ok, same-origin (basic) responses — a 404 navigation is passed through uncached", async () => {
    const { storage } = makeCacheStorage();
    vi.stubGlobal("caches", storage);
    const notFound = makeResponse(`${ORIGIN}/missing`, { ok: false });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => notFound),
    );
    const request = { method: "GET", mode: "navigate", url: `${ORIGIN}/missing` };
    const served = await networkFirstNavigation(
      request as unknown as Request,
      CACHE_NAME,
      "/",
    );
    expect(served).toBe(notFound);
    const cache = await storage.open(CACHE_NAME);
    expect(await cache.keys()).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe("sw-core normalizeStoredResponse (F-034)", () => {
  it("strips content transfer metadata and Vary so stored bytes are served as-is and stay matchable", async () => {
    // Two cached-lying failure modes, both reproduced against vite preview:
    // a response whose headers claim `content-encoding: gzip` while its body
    // is already content-decoded (offline serving would gunzip plain bytes
    // and fail), and `Vary: Origin`, which parser-initiated module/CSS
    // requests (cors-mode, Origin present) can never match against
    // same-origin-mode cache entries (no Origin header).
    const bytes = new TextEncoder().encode("<!doctype html>");
    const lying = new Response(bytes, {
      headers: {
        "content-encoding": "gzip",
        "content-length": "99999",
        vary: "Origin",
        "content-type": "text/html",
      },
    });
    const stored = await normalizeStoredResponse(lying);
    expect(stored.headers.has("content-encoding")).toBe(false);
    expect(stored.headers.has("content-length")).toBe(false);
    expect(stored.headers.has("vary")).toBe(false);
    expect(await stored.text()).toBe("<!doctype html>");
    expect(stored.status).toBe(200);
    // Innocuous headers survive.
    expect(stored.headers.get("content-type")).toBe("text/html");
  });

  it("rebuilds clean responses too, so every stored entry has the same shape", async () => {
    const plain = new Response(new TextEncoder().encode("body").buffer, {
      headers: { "content-type": "text/javascript" },
    });
    const stored = await normalizeStoredResponse(plain);
    expect(stored.headers.get("content-type")).toBe("text/javascript");
    expect(await stored.text()).toBe("body");
  });
});

describe("sw-core pushPayloadToNotification (F-076 AC 1)", () => {
  it("maps a well-formed payload: title, body, tag from the taskId, and the route in data", () => {
    const shape = pushPayloadToNotification(
      JSON.stringify({
        title: "Task assigned to you",
        body: "Trim the hedge",
        taskId: "task-0001",
        route: "#/task/task-0001",
      }),
    );
    expect(shape.title).toBe("Task assigned to you");
    expect(shape.options.body).toBe("Trim the hedge");
    expect(shape.options.tag).toBe("task-0001");
    expect(shape.options.data).toEqual({
      taskId: "task-0001",
      route: "#/task/task-0001",
    });
  });

  it.each([
    ["not json at all"],
    ["[1,2,3]"],
    ["42"],
    ["null"],
    ['"a bare string"'],
    [""],
    [JSON.stringify({ title: 7, body: false, taskId: {}, route: [] })],
    [JSON.stringify({ title: "   ", body: "", taskId: null, route: "" })],
  ])("malformed payload (%j) yields the safe fallback options and never throws", (raw) => {
    const shape = pushPayloadToNotification(raw);
    expect(shape.title).toBe("Groundwork");
    expect(shape.options.body).toBe("New update from Groundwork");
    expect(shape.options.tag).toBe("groundwork");
    expect(shape.options.data).toEqual({ taskId: null, route: "#/" });
  });

  it("a payload with only some fields falls back per field", () => {
    const shape = pushPayloadToNotification(
      JSON.stringify({ title: "Task assigned to you", route: "#/task/t9" }),
    );
    expect(shape.title).toBe("Task assigned to you");
    expect(shape.options.body).toBe("New update from Groundwork");
    expect(shape.options.tag).toBe("groundwork");
    expect(shape.options.data).toEqual({ taskId: null, route: "#/task/t9" });
  });

  it("null/undefined data is the fallback path (the push event carried nothing readable)", () => {
    expect(pushPayloadToNotification(null).title).toBe("Groundwork");
    expect(pushPayloadToNotification(undefined).options.body).toBe(
      "New update from Groundwork",
    );
  });
});

describe("sw-core push route sanitization (F-076)", () => {
  it("only same-origin hash routes survive; anything else falls back to the root", () => {
    expect(sanitizePushRoute("#/task/task-0001")).toBe("#/task/task-0001");
    expect(sanitizePushRoute("#/board")).toBe("#/board");
    expect(sanitizePushRoute("https://evil.example.test/phish")).toBe("#/");
    expect(sanitizePushRoute("/absolute/path")).toBe("#/");
    expect(sanitizePushRoute("")).toBe("#/");
  });

  it("the click target URL resolves the sanitized route against the worker's origin", () => {
    expect(
      pushClickTargetUrl("#/task/task-0001", "http://127.0.0.1:4173"),
    ).toBe("http://127.0.0.1:4173/#/task/task-0001");
    // An off-origin route in a push payload can never steer the worker.
    expect(
      pushClickTargetUrl("https://evil.example.test/", "http://127.0.0.1:4173"),
    ).toBe("http://127.0.0.1:4173/#/");
  });
});

describe("sw-core push + notificationclick events (F-076 deliverable 1)", () => {
  async function firePush(
    handlers: Map<string, (event: unknown) => void>,
    data: { text(): Promise<string> } | null,
  ) {
    const pending: Array<Promise<unknown>> = [];
    handlers.get("push")?.({
      data,
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    await Promise.all(pending);
  }

  async function fireClick(
    handlers: Map<string, (event: unknown) => void>,
    notification: { close(): void; data?: unknown },
  ) {
    const pending: Array<Promise<unknown>> = [];
    handlers.get("notificationclick")?.({
      notification,
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    await Promise.all(pending);
  }

  function makeWindow(url: string, withNavigate = true) {
    return {
      url,
      focus: vi.fn(async () => undefined),
      navigate: withNavigate ? vi.fn(async () => undefined) : undefined,
    };
  }

  it("a push event renders the shaped notification through registration.showNotification", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    await firePush(handlers, {
      text: async () =>
        JSON.stringify({
          title: "Task assigned to you",
          body: "Trim the hedge",
          taskId: "task-0001",
          route: "#/task/task-0001",
        }),
    });
    expect(host.registration.showNotification).toHaveBeenCalledWith(
      "Task assigned to you",
      {
        body: "Trim the hedge",
        tag: "task-0001",
        data: { taskId: "task-0001", route: "#/task/task-0001" },
      },
    );
  });

  it("a push event with unreadable data still renders the fallback notification (no throw)", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    await firePush(handlers, null);
    expect(host.registration.showNotification).toHaveBeenCalledWith(
      "Groundwork",
      {
        body: "New update from Groundwork",
        tag: "groundwork",
        data: { taskId: null, route: "#/" },
      },
    );
  });

  it("a push event whose text() rejects falls back — a broken payload never breaks the worker", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    await firePush(handlers, {
      text: async () => {
        throw new Error("stream gone");
      },
    });
    expect(host.registration.showNotification).toHaveBeenCalledWith(
      "Groundwork",
      expect.objectContaining({ body: "New update from Groundwork" }),
    );
  });

  it("a click focuses an existing window and steers it to the task route", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    const window = makeWindow("http://127.0.0.1:4173/#/board");
    host.clients.matchAll = vi.fn(async () => [window]);
    const close = vi.fn();
    await fireClick(handlers, {
      close,
      data: { taskId: "task-0001", route: "#/task/task-0001" },
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(window.navigate).toHaveBeenCalledWith(
      "http://127.0.0.1:4173/#/task/task-0001",
    );
    expect(host.clients.openWindow).not.toHaveBeenCalled();
  });

  it("a click on a window already at the route focuses without navigating", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    const target = "http://127.0.0.1:4173/#/task/task-0001";
    const window = makeWindow(target);
    host.clients.matchAll = vi.fn(async () => [window]);
    await fireClick(handlers, {
      close: vi.fn(),
      data: { taskId: "task-0001", route: "#/task/task-0001" },
    });
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(window.navigate).not.toHaveBeenCalled();
  });

  it("a window without navigate (older browsers) is focused only — no throw", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    const window = makeWindow("http://127.0.0.1:4173/#/board", false);
    host.clients.matchAll = vi.fn(async () => [window]);
    await fireClick(handlers, {
      close: vi.fn(),
      data: { taskId: "task-0001", route: "#/task/task-0001" },
    });
    expect(window.focus).toHaveBeenCalledTimes(1);
  });

  it("a click with no open window opens one at the route", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    host.clients.matchAll = vi.fn(async () => []);
    await fireClick(handlers, {
      close: vi.fn(),
      data: { taskId: "task-0001", route: "#/task/task-0001" },
    });
    expect(host.clients.openWindow).toHaveBeenCalledWith(
      "http://127.0.0.1:4173/#/task/task-0001",
    );
  });

  it("a click whose payload data is malformed or off-origin lands on the app root", async () => {
    const { host, handlers } = makeHost();
    bindServiceWorker(host as SwScope, { cacheName: CACHE_NAME, precache: [] });
    host.clients.matchAll = vi.fn(async () => []);
    await fireClick(handlers, {
      close: vi.fn(),
      data: { route: "https://evil.example.test/phish" },
    });
    expect(host.clients.openWindow).toHaveBeenCalledWith(
      "http://127.0.0.1:4173/#/",
    );
  });
});
