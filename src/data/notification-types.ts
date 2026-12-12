/**
 * §7.10 per-user notification types (F-074) — the data under M7's push and
 * digest layers. Split into their own module (the 700-line module budget,
 * F-041) and re-exported through "./types" and the public barrel so the
 * seam keeps one import path per feature (the zone/proposal precedent).
 */

/**
 * §7.10 per-user notification preferences (F-074): the three toggles the
 * settings screen (F-075) edits. Every toggle defaults to false (§3 — the
 * app stays fully usable without push), and a user without a stored row
 * HAS the defaults: getMyNotificationPreferences reports them instead of a
 * not-found refusal.
 */
export interface GroundworkNotificationPreferences {
  /** Owner identity key (the account email, canonical form, F-025). */
  userId: string;
  villageKey: string;
  /** §7.10(b): web push at all for this user. */
  pushEnabled: boolean;
  /** §7.10(b): push for assignment/claim-worthy new tasks (team queues). */
  teamQueuePush: boolean;
  /** §7.10(c): the daily email digest. */
  digestEnabled: boolean;
  /** ISO timestamp of the last write (the migration's updated_at). */
  updatedAt: string;
}

/**
 * Input for updateMyNotificationPreferences (F-074, §7.10 per-user tuning):
 * every field optional, at least one required. Unknown fields are refused
 * (notification-validation, deliverable 3).
 */
export interface GroundworkNotificationPreferencesUpdate {
  pushEnabled?: boolean;
  teamQueuePush?: boolean;
  digestEnabled?: boolean;
}

/**
 * A web-push subscription record (F-074, §7.10): the PushManager
 * subscription a server needs to send (§7.7 minimal PII — endpoint +
 * server-minted key material + an advisory user_agent hint, nothing more).
 */
export interface GroundworkPushSubscription {
  id: string;
  /** Owner identity key (the account email, canonical form, F-025). */
  userId: string;
  villageKey: string;
  /** The push-service URL the browser minted (unique per registration). */
  endpoint: string;
  /** The subscription's client public key (base64url). */
  p256dh: string;
  /** The subscription's auth secret (base64url). */
  auth: string;
  /** Client-declared device hint at save time; absent when undeclared. */
  userAgent?: string;
  createdAt: string;
}

/**
 * Input for savePushSubscription (F-074): what the browser's
 * PushManager.subscribe() hands back, minus the wrapper. Saving is
 * idempotent per endpoint — a re-saved endpoint refreshes its keys instead
 * of duplicating the registration.
 */
export interface GroundworkNewPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
}

export type GroundworkGetNotificationPreferencesResult =
  | { ok: true; preferences: GroundworkNotificationPreferences }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

export type GroundworkUpdateNotificationPreferencesResult =
  | { ok: true; preferences: GroundworkNotificationPreferences }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkSavePushSubscriptionResult =
  | { ok: true; subscription: GroundworkPushSubscription }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkListPushSubscriptionsResult =
  | { ok: true; subscriptions: GroundworkPushSubscription[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

export type GroundworkDeletePushSubscriptionResult =
  | { ok: true }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/**
 * One recipient's recorded digest outcome (F-077, §7.10(c)): sent, or
 * skipped with a reason (no-provider | not-property-manager | digest-off |
 * no-email | send-failed). The skip record is the honesty surface — dev/E2E
 * asserts the reason, never a silent nothing.
 */
export interface GroundworkDigestRecipientOutcome {
  recipient: string;
  outcome: "sent" | "skipped";
  reason?: string;
}

/**
 * One digest run's report (F-077, §7.10(c)): the two counts the design
 * names plus the per-recipient outcomes. Counts are honest even when every
 * send is skipped (no-provider reports still carry the real counts).
 */
export interface GroundworkDigestReport {
  /** The run's local date (YYYY-MM-DD) — the counts' "today". */
  date: string;
  openCount: number;
  overdueCount: number;
  entries: GroundworkDigestRecipientOutcome[];
  /** Logged failures that were not recorded skips (never thrown). */
  errors: string[];
}

export type GroundworkSendTestDigestResult =
  | { ok: true; report: GroundworkDigestReport }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/**
 * §7.10 per-user notification surface on the data seam (F-074): every
 * method operates on the signed-in caller's OWN rows (owner-only, the
 * migration's RLS) — there is deliberately no role gate and no other-user
 * surface, because §7.10 tunes notifications per-user in settings.
 * Online-managed (§7.9, the F-045 zones precedent): offline calls are
 * refused up front, nothing rides the outbox.
 */
export interface GroundworkNotifications {
  /**
   * The caller's stored preferences, or the all-false defaults when no row
   * exists yet (§3: the app is fully usable without push — no row is
   * seeded anywhere).
   */
  getMyNotificationPreferences(): Promise<GroundworkGetNotificationPreferencesResult>;
  /**
   * Per-user tuning (§7.10): upserts the caller's preferences row — a
   * first save creates it with the migration's defaults under the provided
   * changes.
   */
  updateMyNotificationPreferences(
    update: GroundworkNotificationPreferencesUpdate,
  ): Promise<GroundworkUpdateNotificationPreferencesResult>;
  /**
   * Registers (or refreshes, same endpoint) the caller's web-push
   * subscription. The keys arrive server-minted by the browser at save
   * time (F-076 wires the actual subscribe call).
   */
  savePushSubscription(
    input: GroundworkNewPushSubscription,
  ): Promise<GroundworkSavePushSubscriptionResult>;
  /** The caller's own subscriptions (all their devices). */
  listMyPushSubscriptions(): Promise<GroundworkListPushSubscriptionsResult>;
  /** Unsubscribes one of the caller's subscriptions by id (owner-only). */
  deletePushSubscription(
    id: string,
  ): Promise<GroundworkDeletePushSubscriptionResult>;
  /**
   * PM-only "send test digest" (F-077, §7.10(c)): triggers the same
   * daily-digest path the scheduled job runs, restricted to the caller.
   * The recorded report (sent/skipped outcomes + the two counts) is what
   * the settings screen renders — the human-checkable path for m7.md.
   * Online-managed like the rest of the notifications surface.
   */
  sendTestDigest(): Promise<GroundworkSendTestDigestResult>;
}
