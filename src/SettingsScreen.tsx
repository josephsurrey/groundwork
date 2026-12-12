import { useCallback, useEffect, useState } from "react";
import { data } from "./data";
import type {
  GroundworkNotificationPreferences,
  GroundworkNotificationPreferencesUpdate,
  GroundworkNotifications,
} from "./data/notification-types";
import type { GroundworkSession } from "./data/types";
import PushSubscriptionSection from "./PushSubscriptionSection";
import { DEFAULT_BROWSER_PUSH } from "./push-browser";
import type { BrowserPushAdapter } from "./push-browser";

/** The three §7.10 toggles, with the field name as the write key. */
type PreferenceField =
  | "pushEnabled"
  | "teamQueuePush"
  | "digestEnabled";

/** Read-back confirmation label per toggle (the F-036 status-surface). */
const FIELD_LABELS: Record<PreferenceField, string> = {
  pushEnabled: "Push notifications",
  teamQueuePush: "Team queue pushes",
  digestEnabled: "Daily digest",
};

interface SettingsScreenProps {
  session: GroundworkSession;
  /** Injectable for tests; defaults to the app's data layer. */
  notifications?: GroundworkNotifications;
  /**
   * Injectable web-push capability for tests; defaults to runtime
   * detection ("PushManager" in window — absent on iOS before install,
   * §3 line 82, and in the jsdom test forks). The default is read at
   * render time so a test can stub the global between renders.
   */
  pushSupported?: boolean;
  /**
   * Injectable browser web-push layer for tests (F-076 deliverable 2);
   * defaults to the app's adapter — the deterministic double in stub/E2E
   * mode, the real Notification + PushManager flow otherwise.
   */
  pushBrowser?: BrowserPushAdapter;
  /** The VAPID public key from env; absent = push not configured. */
  vapidPublicKey?: string;
}

/** Runtime web-push capability (the sw-register.ts typeof-guard pattern). */
function detectPushSupport(): boolean {
  return typeof window !== "undefined" && "PushManager" in window;
}

/**
 * Builds the single-field update for one toggle (explicit branches so the
 * computed key never widens past the seam's update type).
 */
function updateFor(
  field: PreferenceField,
  checked: boolean,
): GroundworkNotificationPreferencesUpdate {
  if (field === "pushEnabled") return { pushEnabled: checked };
  if (field === "teamQueuePush") return { teamQueuePush: checked };
  return { digestEnabled: checked };
}

/**
 * Settings screen (F-075, §7.10): per-user notification tuning — push and
 * team-queue toggles for every signed-in user, the digest toggle visible
 * and editable to the property manager only (§7.10(c) sends the digest to
 * the PM; staff never see it). F-077 adds the PM-only "send test digest"
 * action beside it: the same run the scheduled job performs, its recorded
 * outcome rendered as text. Values load from the seam; every change
 * writes through and the seam's read-back row is what renders (the F-036
 * status-surface pattern — the seam's truth, never optimistic guesses).
 * Notifications are online-managed (F-074, the F-045 zones precedent), so
 * a refused read or write surfaces the seam's deterministic `unavailable`
 * refusal — no silent failure, no outbox. Where push is unsupported (no
 * PushManager), the push toggle is disabled beside a plain text hint; the
 * rest of the app stays fully usable (§3 line 82).
 */
export default function SettingsScreen({
  session,
  notifications = data.notifications,
  pushSupported,
  pushBrowser,
  vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY,
}: SettingsScreenProps) {
  const isPM = session.user.role === "property-manager";
  const [preferences, setPreferences] =
    useState<GroundworkNotificationPreferences | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [digestOutcome, setDigestOutcome] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await notifications.getMyNotificationPreferences();
    if (result.ok) {
      setPreferences(result.preferences);
      setLoadError(null);
    } else {
      // A refused read (offline, signed out) leaves nothing to render —
      // the refusal is the screen's content, per the schedules precedent.
      setPreferences(null);
      setLoadError(result.message);
    }
  }, [notifications]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleToggle(field: PreferenceField, checked: boolean) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setConfirmation(null);
    try {
      const result = await notifications.updateMyNotificationPreferences(
        updateFor(field, checked),
      );
      if (!result.ok) {
        // No optimistic flip: the checkbox keeps the seam's last-known
        // value and the refusal renders (the F-004 honesty rule).
        setActionError(result.message);
        return;
      }
      setPreferences(result.preferences);
      setConfirmation(
        `${FIELD_LABELS[field]} saved ${
          result.preferences[field] ? "on" : "off"
        }`,
      );
    } finally {
      setBusy(false);
    }
  }

  /**
   * F-077 (deliverable 5): the PM-only "send test digest" triggers the same
   * daily-digest path the scheduled job runs (the seam's truth, never an
   * optimistic guess) and renders the RECORDED outcome as text — the
   * human-checkable path for m7.md. A refusal renders in the established
   * action-error affordance; the busy guard is shared with the toggles
   * (one in-flight write at a time, the F-075 pattern).
   */
  async function handleSendTestDigest() {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setConfirmation(null);
    setDigestOutcome(null);
    try {
      const result = await notifications.sendTestDigest();
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      const { report } = result;
      const entry = report.entries[0];
      const delivery = entry === undefined
        ? "no recipients"
        : entry.outcome === "sent"
        ? `sent to ${entry.recipient}`
        : `skipped (${entry.reason ?? "unknown"})`;
      setDigestOutcome(
        `Test digest ${report.date}: ${report.openCount} open, ${
          report.overdueCount
        } overdue — ${delivery}.`,
      );
    } finally {
      setBusy(false);
    }
  }

  const pushAvailable = pushSupported ?? detectPushSupport();

  return (
    <section data-testid="settings-screen" aria-labelledby="settings-heading">
      <h1 id="settings-heading">Settings</h1>
      {loadError !== null ? (
        <p role="alert" data-testid="settings-load-error">
          {loadError}
        </p>
      ) : null}
      {actionError !== null ? (
        <p role="alert" data-testid="settings-action-error">
          {actionError}
        </p>
      ) : null}
      {confirmation !== null ? (
        <p role="status" data-testid="settings-confirmation">
          {confirmation}
        </p>
      ) : null}
      {preferences === null && loadError === null ? (
        <p data-testid="settings-loading">Loading settings…</p>
      ) : null}
      {preferences !== null ? (
        <fieldset data-testid="notification-settings">
          <legend>Notifications</legend>
          {!pushAvailable ? (
            <p data-testid="push-unsupported-hint">
              Push is not available on this device. The app works fully
              without push.
            </p>
          ) : null}
          <p data-testid="settings-row-push">
            <input
              id="settings-push-toggle"
              type="checkbox"
              data-testid="settings-push-toggle"
              checked={preferences.pushEnabled}
              disabled={busy || !pushAvailable}
              onChange={(event) =>
                void handleToggle("pushEnabled", event.target.checked)
              }
            />
            <label htmlFor="settings-push-toggle">Push notifications</label>
          </p>
          {pushAvailable ? (
            <PushSubscriptionSection
              notifications={notifications}
              browserPush={pushBrowser ?? DEFAULT_BROWSER_PUSH}
              vapidPublicKey={vapidPublicKey}
            />
          ) : null}
          <p data-testid="settings-row-team-queue">
            <input
              id="settings-team-queue-toggle"
              type="checkbox"
              data-testid="settings-team-queue-toggle"
              checked={preferences.teamQueuePush}
              disabled={busy}
              onChange={(event) =>
                void handleToggle("teamQueuePush", event.target.checked)
              }
            />
            <label htmlFor="settings-team-queue-toggle">
              New tasks in my team&apos;s queue
            </label>
          </p>
          {isPM ? (
            <>
              <p data-testid="settings-row-digest">
                <input
                  id="settings-digest-toggle"
                  type="checkbox"
                  data-testid="settings-digest-toggle"
                  checked={preferences.digestEnabled}
                  disabled={busy}
                  onChange={(event) =>
                    void handleToggle("digestEnabled", event.target.checked)
                  }
                />
                <label htmlFor="settings-digest-toggle">Daily digest email</label>
              </p>
              <p data-testid="settings-row-test-digest">
                <button
                  type="button"
                  data-testid="settings-send-test-digest"
                  disabled={busy}
                  onClick={() => void handleSendTestDigest()}
                >
                  Send test digest
                </button>
              </p>
              {digestOutcome !== null ? (
                <p role="status" data-testid="settings-digest-outcome">
                  {digestOutcome}
                </p>
              ) : null}
            </>
          ) : null}
        </fieldset>
      ) : null}
    </section>
  );
}
