import { normalizeIdentity } from "./task-validation";
import {
  validateNewPushSubscription,
  validateNotificationPreferencesUpdate,
} from "./notification-validation";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type {
  GroundworkConnectivity,
  GroundworkUser,
} from "./types";
import type {
  GroundworkDeletePushSubscriptionResult,
  GroundworkGetNotificationPreferencesResult,
  GroundworkListPushSubscriptionsResult,
  GroundworkNotificationPreferences,
  GroundworkPushSubscription,
  GroundworkNotifications,
  GroundworkSavePushSubscriptionResult,
  GroundworkUpdateNotificationPreferencesResult,
} from "./notification-types";

export interface StubNotificationsDeps {
  /** The signed-in caller, for owner-only attribution (F-074). */
  currentUser(): GroundworkUser | null;
  /** The stub's injectable clock (same `now` the rest of the stub uses). */
  now(): string;
  /**
   * Notifications stay online-managed (the F-045 zones precedent, spec AC 3):
   * the stub's injectable connectivity gates the surface with the same
   * deterministic `unavailable` refusals the Supabase adapter returns.
   */
  connectivity: GroundworkConnectivity;
  /**
   * Optional shared state bag (F-076): the stub data layer passes one so
   * its send-path wiring (the notify-assignment core) can read the SAME
   * subscriptions/preferences the owner-only seam manages — the service
   * role's RLS bypass, mirrored in memory. Defaults to a fresh bag.
   */
  state?: StubNotificationsState;
}

/**
 * The in-memory §7.10 state (F-074) as a shareable bag (F-076): owner-keyed
 * preference rows plus every subscription record.
 */
export interface StubNotificationsState {
  preferences: Map<string, GroundworkNotificationPreferences>;
  subscriptions: GroundworkPushSubscription[];
}

export function createStubNotificationsState(): StubNotificationsState {
  return { preferences: new Map(), subscriptions: [] };
}

const NOTIFICATION_MESSAGES = {
  offlineRead: "Notifications are unavailable offline",
  offlineWrite: "Notifications are managed online; reconnect to change them",
  notFound: "No subscription found for this id",
  signedOut: "Sign in to manage notifications",
  /** The endpoint-unique collision the RLS-hidden row causes (F-074). */
  endpointTaken: "Could not save the subscription: this device is already registered",
} as const;

/**
 * §7.10 per-user notification state on the stub provider (F-074):
 * deterministic in-memory state with the exact contract the Supabase
 * adapter implements — owner-only preferences and subscriptions (the
 * migration 0009 RLS), all-false defaults when no row exists (§3), endpoint
 * idempotence on save, and online-managed `unavailable` refusals (spec
 * AC 3). There is deliberately NO role gate: §7.10 tunes notifications
 * per-user in settings, so every signed-in role manages its own rows.
 *
 * Returns everything but F-077's `sendTestDigest`: the digest action needs
 * the task read and role, so the composition root (stub.ts) layers it on
 * over this slice — the withAssignmentPush pattern.
 */
export function createStubNotifications(
  deps: StubNotificationsDeps,
): Omit<GroundworkNotifications, "sendTestDigest"> {
  const { currentUser, now, connectivity } = deps;
  const state = deps.state ?? createStubNotificationsState();

  /** Stored preference rows, keyed by the owner's canonical identity. */
  const preferences = state.preferences;

  /** Stored subscription records (F-074), insertion-ordered; ids minted here. */
  const subscriptions = state.subscriptions;
  let subscriptionSequence = 0;

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const offline = (message: string) =>
    ({ ok: false, reason: "unavailable", message }) as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

  /** Fresh copies of records: callers never hold the shared state. */
  function copyPreferences(
    row: GroundworkNotificationPreferences,
  ): GroundworkNotificationPreferences {
    return { ...row };
  }

  function copySubscription(
    subscription: GroundworkPushSubscription,
  ): GroundworkPushSubscription {
    return { ...subscription };
  }

  /** The all-false defaults a user without a stored row HAS (§3). */
  function defaultPreferences(
    userId: string,
  ): GroundworkNotificationPreferences {
    return {
      userId,
      villageKey: DEFAULT_VILLAGE_KEY,
      pushEnabled: false,
      teamQueuePush: false,
      digestEnabled: false,
      updatedAt: now(),
    };
  }

  return {
    async getMyNotificationPreferences(): Promise<GroundworkGetNotificationPreferencesResult> {
      const user = currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return offline(NOTIFICATION_MESSAGES.offlineRead);
      }
      const userId = normalizeIdentity(user.email);
      const row = preferences.get(userId);
      return {
        ok: true,
        preferences: copyPreferences(row ?? defaultPreferences(userId)),
      };
    },

    async updateMyNotificationPreferences(
      update,
    ): Promise<GroundworkUpdateNotificationPreferencesResult> {
      const user = currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return offline(NOTIFICATION_MESSAGES.offlineWrite);
      }
      const validated = validateNotificationPreferencesUpdate(update);
      if (!validated.ok) return invalid(validated.message);
      const userId = normalizeIdentity(user.email);
      const existing = preferences.get(userId);
      const row: GroundworkNotificationPreferences = {
        ...(existing ?? defaultPreferences(userId)),
        ...validated.value,
        updatedAt: now(),
      };
      preferences.set(userId, row);
      return { ok: true, preferences: copyPreferences(row) };
    },

    async savePushSubscription(
      input,
    ): Promise<GroundworkSavePushSubscriptionResult> {
      const user = currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return offline(NOTIFICATION_MESSAGES.offlineWrite);
      }
      const validated = validateNewPushSubscription(input);
      if (!validated.ok) return invalid(validated.message);
      const userId = normalizeIdentity(user.email);
      const existing = subscriptions.find(
        (subscription) => subscription.endpoint === validated.value.endpoint,
      );
      if (existing !== undefined && existing.userId !== userId) {
        // The endpoint-unique collision: RLS hides the other owner's row
        // from the Supabase adapter, whose insert then hits 23505 — both
        // refuse with `unavailable` (mirrored-suites parity, AC 4).
        return offline(NOTIFICATION_MESSAGES.endpointTaken);
      }
      if (existing !== undefined) {
        // Idempotent per endpoint: the re-registration refreshes its keys
        // (and device hint) instead of duplicating the row.
        existing.p256dh = validated.value.p256dh;
        existing.auth = validated.value.auth;
        if (validated.value.userAgent !== undefined) {
          existing.userAgent = validated.value.userAgent;
        } else {
          delete existing.userAgent;
        }
        return { ok: true, subscription: copySubscription(existing) };
      }
      subscriptionSequence += 1;
      const subscription: GroundworkPushSubscription = {
        id: `sub-${String(subscriptionSequence).padStart(4, "0")}`,
        userId,
        villageKey: DEFAULT_VILLAGE_KEY,
        endpoint: validated.value.endpoint,
        p256dh: validated.value.p256dh,
        auth: validated.value.auth,
        createdAt: now(),
        ...(validated.value.userAgent === undefined
          ? {}
          : { userAgent: validated.value.userAgent }),
      };
      subscriptions.push(subscription);
      return { ok: true, subscription: copySubscription(subscription) };
    },

    async listMyPushSubscriptions(): Promise<GroundworkListPushSubscriptionsResult> {
      const user = currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return offline(NOTIFICATION_MESSAGES.offlineRead);
      }
      const userId = normalizeIdentity(user.email);
      const mine = subscriptions
        .filter((subscription) => subscription.userId === userId)
        .sort((a, b) =>
          a.createdAt === b.createdAt
            ? a.id.localeCompare(b.id)
            : a.createdAt.localeCompare(b.createdAt),
        )
        .map(copySubscription);
      return { ok: true, subscriptions: mine };
    },

    async deletePushSubscription(
      id,
    ): Promise<GroundworkDeletePushSubscriptionResult> {
      const user = currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return offline(NOTIFICATION_MESSAGES.offlineWrite);
      }
      const userId = normalizeIdentity(user.email);
      const index = subscriptions.findIndex(
        (subscription) =>
          subscription.id === id.trim() && subscription.userId === userId,
      );
      if (index === -1) {
        // Another owner's row is invisible here exactly as RLS makes it
        // invisible to the Supabase adapter's owner-scoped delete.
        return {
          ok: false,
          reason: "not-found",
          message: NOTIFICATION_MESSAGES.notFound,
        };
      }
      subscriptions.splice(index, 1);
      return { ok: true };
    },
  };
}
