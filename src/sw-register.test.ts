import { afterEach, describe, expect, it, vi } from "vitest";
import { SW_SCRIPT_URL, registerServiceWorker } from "./sw-register";

// F-034: registration must be safe in every environment the team runs —
// a no-op outside production builds and wherever serviceWorker is absent
// (node/jsdom vitest forks), and failure-tolerant on real devices. The
// dependencies are injected so node-fork tests exercise the full path.

function makeContainer(
  register: (scriptUrl: string) => Promise<ServiceWorkerRegistration>,
) {
  return { register };
}

function makeTarget() {
  const listeners: Array<() => void> = [];
  return {
    target: {
      addEventListener: (type: "load", listener: () => void) => {
        expect(type).toBe("load");
        listeners.push(listener);
      },
    },
    listeners,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("registerServiceWorker (F-034)", () => {
  it("is a no-op outside production builds (vitest, dev server)", () => {
    const register = vi.fn();
    const { target, listeners } = makeTarget();
    registerServiceWorker({ prod: false, serviceWorker: makeContainer(register), target });
    listeners[0]?.();
    expect(register).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(0);
  });

  it("is a no-op when serviceWorker is unavailable (node/jsdom test forks, older engines)", () => {
    const { target, listeners } = makeTarget();
    registerServiceWorker({ prod: true, serviceWorker: undefined, target });
    registerServiceWorker({ prod: true, serviceWorker: null, target });
    expect(listeners).toHaveLength(0);
  });

  it("in production registers ./sw.js on the window load event", () => {
    const register = vi.fn(async () => ({}) as ServiceWorkerRegistration);
    const { target, listeners } = makeTarget();
    registerServiceWorker({ prod: true, serviceWorker: makeContainer(register), target });
    expect(listeners).toHaveLength(1);
    listeners[0]?.();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith(SW_SCRIPT_URL);
    expect(SW_SCRIPT_URL).toBe("./sw.js");
  });

  it("a refused registration degrades to online-only behavior without throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const register = vi.fn(async (): Promise<ServiceWorkerRegistration> => {
      throw new Error("SecurityError: denied");
    });
    const { target, listeners } = makeTarget();
    registerServiceWorker({ prod: true, serviceWorker: makeContainer(register), target });
    expect(() => listeners[0]?.()).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalledWith(
      "[groundwork] service worker registration failed",
      expect.any(Error),
    );
  });
});
