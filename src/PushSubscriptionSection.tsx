import { useEffect, useState } from "react";
import { USER_AGENT_MAX_LENGTH } from "./data";
import type { GroundworkNotifications } from "./data/notification-types";
import type { BrowserPushAdapter } from "./push-browser";

interface PushSubscriptionSectionProps {
  notifications: GroundworkNotifications;
  browserPush: BrowserPushAdapter;
  /** The VAPID public key from env; undefined = push is not configured. */
  vapidPublicKey?: string;
}

/** State text per the deliverable-2 machine (plain text, never a toast). */
const STATUS_TEXT = {
  on: "Push is on for this device.",
  off: "Push is off for this device.",
  pending: "Waiting for push permission…",
  denied:
    "Push permission denied. Notifications stay off; the app works fully without push.",
  dismissed:
    "Push permission was not granted. Notifications stay off; the app works fully without push.",
} as const;

/**
 * F-076 deliverable 2 (§7.10(b)): the settings screen's device push
 * subscription flow. Permission is requested ONLY on the explicit enable
 * action — never on load, never as a side effect (AC 5's zero-prompt
 * invariant). The machine: granted → PushManager.subscribe with the VAPID
 * key → seam save → read-back rendered; denied → denied text, no seam write;
 * no PushManager → the screen-level hint (F-075) with this section absent;
 * no VAPID key → the unconfigured hint, no seam write. Turning push off
 * unsubscribes the browser AND deletes the seam row. All outcomes render as
 * plain text (the seam's truth, the F-036 status-surface pattern — but no
 * live-region roles here: the toggles' confirmation owns the screen's one
 * status affordance).
 */
export default function PushSubscriptionSection({
  notifications,
  browserPush,
  vapidPublicKey,
}: PushSubscriptionSectionProps) {
  const [status, setStatus] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const device = await browserPush.getSubscription();
      if (cancelled) return;
      setSubscribed(device !== null);
      setStatus(device === null ? STATUS_TEXT.off : STATUS_TEXT.on);
    })();
    return () => {
      cancelled = true;
    };
  }, [browserPush]);

  async function handleEnable() {
    if (busy) return;
    setBusy(true);
    setStatus(STATUS_TEXT.pending);
    try {
      const permission = await browserPush.requestPermission();
      if (permission === "denied") {
        // Deliverable 2: denied → denied text, NO seam write.
        setSubscribed(false);
        setStatus(STATUS_TEXT.denied);
        return;
      }
      if (permission !== "granted") {
        setSubscribed(false);
        setStatus(STATUS_TEXT.dismissed);
        return;
      }
      const subscription = await browserPush.subscribe(vapidPublicKey ?? "");
      const saved = await notifications.savePushSubscription({
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        userAgent: navigator.userAgent.slice(0, USER_AGENT_MAX_LENGTH),
      });
      if (!saved.ok) {
        setStatus(saved.message);
        return;
      }
      // Read-back (AC 2): the seam's list is what renders, never a guess.
      const readBack = await notifications.listMyPushSubscriptions();
      const known =
        readBack.ok &&
        readBack.subscriptions.some(
          (row) => row.endpoint === subscription.endpoint,
        );
      setSubscribed(known);
      setStatus(known ? STATUS_TEXT.on : STATUS_TEXT.off);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Could not enable push",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    if (busy) return;
    setBusy(true);
    try {
      const device = await browserPush.getSubscription();
      if (device !== null) {
        await device.unsubscribe();
      }
      const readBack = await notifications.listMyPushSubscriptions();
      if (readBack.ok && device !== null) {
        const row = readBack.subscriptions.find(
          (candidate) => candidate.endpoint === device.endpoint,
        );
        if (row !== undefined) {
          const deleted = await notifications.deletePushSubscription(row.id);
          // A not-found row (already pruned server-side) still ends off.
          if (!deleted.ok && deleted.reason !== "not-found") {
            setStatus(deleted.message);
            return;
          }
        }
      }
      setSubscribed(false);
      setStatus(STATUS_TEXT.off);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Could not turn push off",
      );
    } finally {
      setBusy(false);
    }
  }

  const capability = browserPush.capability(vapidPublicKey);

  return (
    <p data-testid="push-subscription-row">
      <span data-testid="push-subscription-status">{status}</span>
      {capability === "unconfigured" ? (
        <span data-testid="push-unconfigured-hint">
          Push is not configured for this build. The app works fully without
          push.
        </span>
      ) : subscribed ? (
        <button
          type="button"
          data-testid="push-disable-button"
          disabled={busy}
          onClick={() => void handleDisable()}
        >
          Turn off push
        </button>
      ) : (
        <button
          type="button"
          data-testid="push-enable-button"
          disabled={busy}
          onClick={() => void handleEnable()}
        >
          Enable push
        </button>
      )}
    </p>
  );
}
