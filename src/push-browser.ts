/**
 * F-076 browser web-push layer (§7.10(b)): the sliver of browser API the
 * settings screen's subscription flow uses, behind one injectable adapter.
 * The real adapter drives Notification + PushManager with the VAPID public
 * key from env; the deterministic double fabricates a subscription and never
 * touches the real permission prompt, so dev/E2E exercises the full flow
 * without keys or prompts (spec deliverable 4's test-double rule; AC 4).
 * The default resolves by data provider: stub mode on a push-capable browser
 * gets the double — a browser without PushManager (iOS before install, §3
 * line 82) still gets the F-075 unsupported hint, never the double.
 */
import { resolveDataProviderName } from "./data";

export type BrowserPushCapability =
  | "unsupported"
  | "unconfigured"
  | "ready";

/** What the flow needs from a PushSubscription, minus the wrapper. */
export interface BrowserPushSubscriptionShape {
  endpoint: string;
  p256dh: string;
  auth: string;
  unsubscribe(): Promise<boolean>;
}

export interface BrowserPushAdapter {
  /** Whether the subscribe flow can run in this context at all. */
  capability(vapidPublicKey: string | undefined): BrowserPushCapability;
  permission(): NotificationPermission;
  /** The ONLY caller is the settings screen's explicit enable action. */
  requestPermission(): Promise<NotificationPermission>;
  subscribe(vapidPublicKey: string): Promise<BrowserPushSubscriptionShape>;
  /** This device's current registration, or null when unsubscribed. */
  getSubscription(): Promise<BrowserPushSubscriptionShape | null>;
}

/** The default adapter: the deterministic double in stub data mode (dev/E2E
 * — no Supabase env in the build), the real browser flow otherwise. */
export function createDefaultBrowserPush(): BrowserPushAdapter {
  const provider = resolveDataProviderName({
    supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
    supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
  });
  if (
    provider === "stub" &&
    typeof window !== "undefined" &&
    "PushManager" in window
  ) {
    return createStubBrowserPush();
  }
  return createRealBrowserPush();
}

/** The app's default adapter, created once (import.meta.env is compile-time
 * constant, so the provider decision never changes within a session). */
export const DEFAULT_BROWSER_PUSH: BrowserPushAdapter =
  createDefaultBrowserPush();

/** The production adapter: real Notification + PushManager (§7.10(b)). */
export function createRealBrowserPush(): BrowserPushAdapter {
  const hasPushManager = (): boolean =>
    typeof window !== "undefined" && "PushManager" in window;

  async function serviceWorkerPushManager(): Promise<PushManager> {
    const registration = await navigator.serviceWorker.ready;
    return registration.pushManager;
  }

  function toShape(
    subscription: PushSubscription,
  ): BrowserPushSubscriptionShape {
    return {
      endpoint: subscription.endpoint,
      p256dh: toBase64Url(subscription.getKey("p256dh")),
      auth: toBase64Url(subscription.getKey("auth")),
      unsubscribe: () => subscription.unsubscribe(),
    };
  }

  return {
    capability(vapidPublicKey) {
      if (!hasPushManager()) return "unsupported";
      if (vapidPublicKey === undefined || vapidPublicKey.length === 0) {
        return "unconfigured";
      }
      return "ready";
    },
    permission(): NotificationPermission {
      if (typeof Notification === "undefined") return "denied";
      return Notification.permission;
    },
    async requestPermission(): Promise<NotificationPermission> {
      if (typeof Notification === "undefined") return "denied";
      return Notification.requestPermission();
    },
    async subscribe(vapidPublicKey): Promise<BrowserPushSubscriptionShape> {
      const pushManager = await serviceWorkerPushManager();
      const subscription = await pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
      return toShape(subscription);
    },
    async getSubscription(): Promise<BrowserPushSubscriptionShape | null> {
      try {
        const pushManager = await serviceWorkerPushManager();
        const subscription = await pushManager.getSubscription();
        return subscription === null ? null : toShape(subscription);
      } catch {
        // No service worker (or no push capability): unsubscribed.
        return null;
      }
    },
  };
}

export interface StubBrowserPushOptions {
  /** The permission the double reports; default granted (deterministic). */
  permission?: NotificationPermission;
}

/**
 * The dev/E2E double: fabricates a stable subscription per browser session,
 * never requests a real permission (AC 5's zero-prompt invariant holds even
 * on the enable action), and consults no VAPID key — it mints its own.
 */
export function createStubBrowserPush(
  options: StubBrowserPushOptions = {},
): BrowserPushAdapter {
  const granted = options.permission ?? "granted";
  let sequence = 0;
  let current: BrowserPushSubscriptionShape | null = null;
  return {
    capability(): BrowserPushCapability {
      // The double fabricates its key material, so the VAPID key is not
      // consulted; the unsupported case is the settings screen's own
      // PushManager check (the F-075 hint path), which hides this section.
      return "ready";
    },
    permission: () => granted,
    async requestPermission(): Promise<NotificationPermission> {
      return granted;
    },
    async subscribe(): Promise<BrowserPushSubscriptionShape> {
      sequence += 1;
      current = {
        endpoint: `https://push.stub.groundwork.test/send/${sequence}`,
        p256dh: `stub-p256dh-${sequence}`,
        auth: `stub-auth-${sequence}`,
        unsubscribe: async () => {
          current = null;
          return true;
        },
      };
      return current;
    },
    async getSubscription(): Promise<BrowserPushSubscriptionShape | null> {
      return current;
    },
  };
}

/** RFC 8292: the applicationServerKey is the URL-safe base64 P-256 key. */
function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** The subscription's server-minted keys arrive as bytes; the seam stores
 * them base64url (F-074's GroundworkNewPushSubscription contract). */
function toBase64Url(buffer: ArrayBuffer | null): string {
  if (buffer === null) return "";
  let binary = "";
  for (const byte of new Uint8Array(buffer)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
