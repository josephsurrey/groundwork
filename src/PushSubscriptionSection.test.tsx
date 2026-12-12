// @vitest-environment jsdom
// Push subscription flow tests (F-076 AC 2, deliverable 2): the settings
// screen's device subscription state machine over the F-074 seam and the
// injectable browser-push layer. The browser double is the SHIPPED stub
// double (createStubBrowserPush — dev/E2E uses the same code) wrapped with
// call counters; seam calls go through spy wrappers over the REAL stub
// provider. Assertions are on DOM text and call records (text-only).
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import PushSubscriptionSection from "./PushSubscriptionSection";
import { createStubBrowserPush } from "./push-browser";
import type { BrowserPushAdapter } from "./push-browser";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import type { GroundworkNotifications } from "./data/notification-types";
import type { GroundworkSession } from "./data/types";

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
});

type Stub = ReturnType<typeof createStubData>;

async function makeSession(stub: Stub, email: string): Promise<GroundworkSession> {
  const result = await stub.auth.signIn(email, STUB_FIXTURE_PASSWORD);
  if (!result.ok) throw new Error(`stub sign-in failed for ${email}`);
  return result.session;
}

/** A fully observed browser-push double over the shipped stub double. */
function observedBrowserPush(
  options: { permission?: NotificationPermission } = {},
) {
  const inner = createStubBrowserPush({
    permission: options.permission ?? "granted",
  });
  const calls = { requestPermission: 0, subscribe: 0, unsubscribe: 0 };
  const adapter: BrowserPushAdapter = {
    capability: (vapid) => inner.capability(vapid),
    permission: () => inner.permission(),
    requestPermission: async () => {
      calls.requestPermission += 1;
      return inner.requestPermission();
    },
    subscribe: async (vapid) => {
      calls.subscribe += 1;
      return inner.subscribe(vapid);
    },
    getSubscription: async () => {
      const device = await inner.getSubscription();
      if (device === null) return null;
      return {
        ...device,
        // The unsubscribe lives on the registration object (the browser
        // shape) — count it there too, the disable flow's call.
        unsubscribe: async () => {
          calls.unsubscribe += 1;
          return device.unsubscribe();
        },
      };
    },
  };
  return { adapter, calls };
}

/** A scripted adapter for the capability paths the stub double can't take.
 * Any member may be overridden (gv-tester F-076: the subscribe-failure path). */
function scriptedAdapter(
  overrides: Partial<BrowserPushAdapter> = {},
): BrowserPushAdapter {
  return {
    capability: () => "ready",
    permission: () => "granted",
    requestPermission: async () => "granted",
    subscribe: async () => {
      throw new Error("not expected in this test");
    },
    getSubscription: async () => null,
    ...overrides,
  };
}

/** Spy wrappers around the stub seam's subscription methods. */
function spyNotifications(stub: Stub): {
  notifications: GroundworkNotifications;
  calls: { saves: number; deletes: number };
} {
  const calls = { saves: 0, deletes: 0 };
  const notifications: GroundworkNotifications = {
    ...stub.notifications,
    async savePushSubscription(input) {
      calls.saves += 1;
      return stub.notifications.savePushSubscription(input);
    },
    async deletePushSubscription(id) {
      calls.deletes += 1;
      return stub.notifications.deletePushSubscription(id);
    },
  };
  return { notifications, calls };
}

async function renderSection(
  stub: Stub,
  browserPush: BrowserPushAdapter,
  vapidPublicKey = "stub-vapid-public-key",
) {
  const { notifications, calls } = spyNotifications(stub);
  render(
    <PushSubscriptionSection
      notifications={notifications}
      browserPush={browserPush}
      vapidPublicKey={vapidPublicKey}
    />,
  );
  await screen.findByTestId("push-subscription-status");
  return { notifications, seamCalls: calls };
}

describe("push subscription section (F-076 AC 2)", () => {
  it("renders the off state on mount and NEVER requests permission outside the enable action", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush();
    await renderSection(stub, adapter);
    expect(screen.getByTestId("push-subscription-status").textContent).toBe(
      "Push is off for this device.",
    );
    expect(screen.getByTestId("push-enable-button").textContent).toBe(
      "Enable push",
    );
    expect(calls.requestPermission).toBe(0);
  });

  it("granted: the enable action requests permission once, subscribes, saves through the seam, and the read-back renders on (AC 2)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush();
    const { seamCalls } = await renderSection(stub, adapter);

    fireEvent.click(screen.getByTestId("push-enable-button"));
    expect(await screen.findByTestId("push-subscription-status").then((node) => node.textContent)).toBe(
      "Push is on for this device.",
    );
    expect(calls.requestPermission).toBe(1);
    expect(calls.subscribe).toBe(1);
    expect(seamCalls.saves).toBe(1);
    // The seam's truth, read back fresh outside the component.
    const readBack = await stub.notifications.listMyPushSubscriptions();
    expect(readBack.ok).toBe(true);
    if (readBack.ok) {
      expect(readBack.subscriptions).toHaveLength(1);
      expect(readBack.subscriptions[0].endpoint).toBe(
        "https://push.stub.groundwork.test/send/1",
      );
      expect(readBack.subscriptions[0].userId).toBe(
        "gardener@groundwork.test",
      );
    }
    // The enable button became the disable affordance.
    expect(screen.getByTestId("push-disable-button").textContent).toBe(
      "Turn off push",
    );
    expect(screen.queryByTestId("push-enable-button")).toBeNull();
  });

  it("denied: the denied text renders and NO seam write happens (AC 2)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush({ permission: "denied" });
    await renderSection(stub, adapter);

    fireEvent.click(screen.getByTestId("push-enable-button"));
    const status = await screen.findByTestId("push-subscription-status");
    expect(status.textContent).toBe(
      "Push permission denied. Notifications stay off; the app works fully without push.",
    );
    expect(calls.requestPermission).toBe(1);
    expect(calls.subscribe).toBe(0);
    const readBack = await stub.notifications.listMyPushSubscriptions();
    expect(readBack.ok && readBack.subscriptions).toHaveLength(0);
    expect(screen.queryByTestId("push-disable-button")).toBeNull();
  });

  it("dismissed (permission default): the dismissed text renders and no seam write happens", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush({ permission: "default" });
    await renderSection(stub, adapter);

    fireEvent.click(screen.getByTestId("push-enable-button"));
    const status = await screen.findByTestId("push-subscription-status");
    expect(status.textContent).toBe(
      "Push permission was not granted. Notifications stay off; the app works fully without push.",
    );
    expect(calls.subscribe).toBe(0);
    const readBack = await stub.notifications.listMyPushSubscriptions();
    expect(readBack.ok && readBack.subscriptions).toHaveLength(0);
  });

  it("unconfigured (no VAPID key): the hint renders and there is no enable affordance to write with", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    await renderSection(stub, scriptedAdapter({
      capability: () => "unconfigured",
    }));
    expect(
      screen.getByTestId("push-unconfigured-hint").textContent,
    ).toBe(
      "Push is not configured for this build. The app works fully without push.",
    );
    expect(screen.queryByTestId("push-enable-button")).toBeNull();
    expect(screen.queryByTestId("push-disable-button")).toBeNull();
  });

  it("disable: the browser registration unsubscribes AND the seam row is deleted, matched by endpoint (AC 2)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush();
    const { seamCalls } = await renderSection(stub, adapter);

    // Subscribe first (the real flow), so a seam row and a device
    // registration both exist.
    fireEvent.click(screen.getByTestId("push-enable-button"));
    await screen.findByTestId("push-disable-button");

    fireEvent.click(screen.getByTestId("push-disable-button"));
    expect(await screen.findByTestId("push-subscription-status").then((node) => node.textContent)).toBe(
      "Push is off for this device.",
    );
    expect(calls.unsubscribe).toBe(1);
    expect(seamCalls.deletes).toBe(1);
    const readBack = await stub.notifications.listMyPushSubscriptions();
    expect(readBack.ok && readBack.subscriptions).toHaveLength(0);
    expect(screen.getByTestId("push-enable-button")).toBeDefined();
  });

  it("disable with an already-pruned seam row (not-found) still ends off", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush();
    await renderSection(stub, adapter);
    fireEvent.click(screen.getByTestId("push-enable-button"));
    await screen.findByTestId("push-disable-button");

    // The server pruned the row out from under this device (the 404/410
    // path): delete refuses not-found, the flow still ends off.
    const rows = await stub.notifications.listMyPushSubscriptions();
    if (!rows.ok) throw new Error("read-back failed");
    await stub.notifications.deletePushSubscription(rows.subscriptions[0].id);

    fireEvent.click(screen.getByTestId("push-disable-button"));
    const status = await screen.findByTestId("push-subscription-status");
    expect(status.textContent).toBe("Push is off for this device.");
    expect(calls.unsubscribe).toBe(1);
  });

  it("a refused save renders the seam's message and the device stays off", async () => {
    const stub = createStubData();
    const offline = {
      ...stub.notifications,
      savePushSubscription: async () =>
        ({
          ok: false,
          reason: "unavailable",
          message: "Notifications are unavailable offline",
        }) as const,
    } as GroundworkNotifications;
    render(
      <PushSubscriptionSection
        notifications={offline}
        browserPush={observedBrowserPush().adapter}
        vapidPublicKey="stub-vapid-public-key"
      />,
    );
    await screen.findByTestId("push-subscription-status");
    fireEvent.click(screen.getByTestId("push-enable-button"));
    const status = await screen.findByTestId("push-subscription-status");
    expect(status.textContent).toBe("Notifications are unavailable offline");
    expect(screen.queryByTestId("push-disable-button")).toBeNull();
  });

  it("the busy guard holds: rapid clicks while the enable is in flight subscribe exactly once", async () => {
    const stub = createStubData();
    // The save must succeed once released; the session variable is unused.
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush();
    // Hold the seam save until the test releases it (the F-075 busy-guard
    // pattern): the section stays busy across both clicks.
    let saves = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const notifications: GroundworkNotifications = {
      ...stub.notifications,
      async savePushSubscription(input) {
        saves += 1;
        await gate;
        return stub.notifications.savePushSubscription(input);
      },
    };
    render(
      <PushSubscriptionSection
        notifications={notifications}
        browserPush={adapter}
        vapidPublicKey="stub-vapid-public-key"
      />,
    );
    await screen.findByTestId("push-subscription-status");
    const enable = screen.getByTestId("push-enable-button");
    fireEvent.click(enable);
    fireEvent.click(enable);
    release?.();
    expect(await screen.findByTestId("push-disable-button")).toBeDefined();
    expect(calls.subscribe).toBe(1);
    expect(saves).toBe(1);
  });
});

// Tester adversarial additions (gv-tester, F-076): the enable flow's
// rejection paths the builder's suite did not pin — the seam save and the
// browser subscribe THROWING (vs returning !ok), landing in the catch that
// must render the error and leave the device off with no seam write.
describe("push subscription section - tester additions (F-076)", () => {
  it("a THROWING seam save is caught: the error renders and the device stays off (no faked on-state)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { adapter, calls } = observedBrowserPush();
    const notifications: GroundworkNotifications = {
      ...stub.notifications,
      async savePushSubscription() {
        throw new Error("seam storage exploded");
      },
    };
    render(
      <PushSubscriptionSection
        notifications={notifications}
        browserPush={adapter}
        vapidPublicKey="stub-vapid-public-key"
      />,
    );
    await screen.findByTestId("push-subscription-status");
    fireEvent.click(screen.getByTestId("push-enable-button"));
    const status = await screen.findByTestId("push-subscription-status");
    expect(status.textContent).toBe("seam storage exploded");
    // The affordance returns to enable: busy released, still not subscribed.
    expect(screen.getByTestId("push-enable-button")).toBeDefined();
    expect(screen.queryByTestId("push-disable-button")).toBeNull();
    expect(calls.subscribe).toBe(1);
    expect(calls.requestPermission).toBe(1);
  });

  it("a subscribe failure after granted permission is caught: the error renders and NO seam write happens", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const { notifications, calls } = spyNotifications(stub);
    const adapter = scriptedAdapter({
      subscribe: async () => {
        throw new Error("push service unreachable");
      },
    });
    render(
      <PushSubscriptionSection
        notifications={notifications}
        browserPush={adapter}
        vapidPublicKey="stub-vapid-public-key"
      />,
    );
    await screen.findByTestId("push-subscription-status");
    fireEvent.click(screen.getByTestId("push-enable-button"));
    const status = await screen.findByTestId("push-subscription-status");
    expect(status.textContent).toBe("push service unreachable");
    expect(screen.getByTestId("push-enable-button")).toBeDefined();
    expect(screen.queryByTestId("push-disable-button")).toBeNull();
    expect(calls.saves).toBe(0);
    expect(calls.deletes).toBe(0);
  });
});
