import { normalizeIdentity } from "./task-validation";
import {
  validateNewPushSubscription,
  validateNotificationPreferencesUpdate,
} from "./notification-validation";
import { signedOut } from "./supabase-client";
import type {
  SupabaseDataClient,
  SupabaseNotificationPreferencesInsert,
  SupabaseNotificationPreferencesRow,
  SupabaseNotificationPreferencesUpdate,
  SupabasePushSubscriptionInsert,
  SupabasePushSubscriptionRow,
  SupabasePushSubscriptionUpdate,
} from "./supabase-client";
import { newSubscriptionId } from "./supabase-rows";
import type {
  GroundworkConnectivity,
  GroundworkDigestReport,
  GroundworkUser,
} from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type {
  GroundworkDeletePushSubscriptionResult,
  GroundworkGetNotificationPreferencesResult,
  GroundworkListPushSubscriptionsResult,
  GroundworkNotificationPreferences,
  GroundworkNotifications,
  GroundworkPushSubscription,
  GroundworkSavePushSubscriptionResult,
  GroundworkSendTestDigestResult,
  GroundworkUpdateNotificationPreferencesResult,
} from "./notification-types";

export interface SupabaseNotificationsDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  currentUser(): Promise<GroundworkUser | null>;
  /** Injectable for tests; defaults to the runtime fetch (F-003 precedent). */
  fetchFn?: typeof fetch;
  /** The project URL — the edge-function base (the create-staff path). */
  supabaseUrl: string;
  /** The public anon key sent alongside the caller's JWT. */
  supabaseAnonKey: string;
}

const NOTIFICATION_MESSAGES = {
  offlineRead: "Notifications are unavailable offline",
  offlineWrite: "Notifications are managed online; reconnect to change them",
  notFound: "No subscription found for this id",
  signedOut: "Sign in to manage notifications",
} as const;

/**
 * §7.10 per-user notification state on the Supabase provider (F-074):
 * owner-only preferences and subscriptions (migration 0009_notifications.sql
 * — every policy compares user_id to auth.email()), all-false defaults when
 * no row exists (§3), endpoint idempotence on save, and ONLINE-managed
 * refusals (§7.9, the F-045 zones precedent) — nothing here touches the
 * outbox. There is deliberately NO role gate: §7.10 tunes notifications
 * per-user in settings, so every signed-in role manages its own rows, and
 * the send path (edge function, service role) bypasses RLS server-side.
 */
export function createSupabaseNotifications(
  deps: SupabaseNotificationsDeps,
): GroundworkNotifications {
  const { client, connectivity, currentUser } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const supabaseUrl = deps.supabaseUrl;
  const supabaseAnonKey = deps.supabaseAnonKey;

  const offlineRefusal = (): {
    ok: false;
    reason: "unavailable";
    message: string;
  } => ({
    ok: false,
    reason: "unavailable",
    message: NOTIFICATION_MESSAGES.offlineWrite,
  });

  function rowToPreferences(
    row: SupabaseNotificationPreferencesRow,
  ): GroundworkNotificationPreferences {
    return {
      userId: row.user_id,
      villageKey: row.village_key,
      pushEnabled: row.push_enabled ?? false,
      teamQueuePush: row.team_queue_push ?? false,
      digestEnabled: row.digest_enabled ?? false,
      updatedAt: row.updated_at ?? "",
    };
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
      updatedAt: new Date().toISOString(),
    };
  }

  function rowToSubscription(
    row: SupabasePushSubscriptionRow,
  ): GroundworkPushSubscription {
    const subscription: GroundworkPushSubscription = {
      id: row.id,
      userId: row.user_id,
      villageKey: row.village_key,
      endpoint: row.endpoint ?? "",
      p256dh: row.p256dh ?? "",
      auth: row.auth ?? "",
      createdAt: row.created_at ?? "",
    };
    if (row.user_agent !== null && row.user_agent !== undefined) {
      subscription.userAgent = row.user_agent;
    }
    return subscription;
  }

  async function readMyPreferencesRow(
    userId: string,
  ): Promise<SupabaseNotificationPreferencesRow | null> {
    const { data, error } = await client
      .from("notification_preferences")
      .select()
      .eq("user_id", userId);
    if (error !== null) {
      throw new Error(
        `Could not load the notification settings: ${error.message}`,
      );
    }
    return (data ?? [])[0] ?? null;
  }

  return {
    /** Stored preferences, or the all-false defaults when absent (§3). */
    async getMyNotificationPreferences(): Promise<GroundworkGetNotificationPreferencesResult> {
      const user = await currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return {
          ok: false,
          reason: "unavailable",
          message: NOTIFICATION_MESSAGES.offlineRead,
        };
      }
      const userId = normalizeIdentity(user.email);
      try {
        const row = await readMyPreferencesRow(userId);
        if (row === null) {
          return { ok: true, preferences: defaultPreferences(userId) };
        }
        return { ok: true, preferences: rowToPreferences(row) };
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Could not load the notification settings",
        };
      }
    },

    /** Per-user tuning (§7.10): an upsert under the caller's identity. */
    async updateMyNotificationPreferences(
      update,
    ): Promise<GroundworkUpdateNotificationPreferencesResult> {
      const user = await currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) return offlineRefusal();
      const validated = validateNotificationPreferencesUpdate(update);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const userId = normalizeIdentity(user.email);
      const now = new Date().toISOString();
      try {
        const row = await readMyPreferencesRow(userId);
        if (row !== null) {
          // Snake_case column mapping — the validation value's camelCase
          // keys never reach the SQL layer (the insert path mirrors it).
          const changes: SupabaseNotificationPreferencesUpdate = {
            ...(validated.value.pushEnabled === undefined
              ? {}
              : { push_enabled: validated.value.pushEnabled }),
            ...(validated.value.teamQueuePush === undefined
              ? {}
              : { team_queue_push: validated.value.teamQueuePush }),
            ...(validated.value.digestEnabled === undefined
              ? {}
              : { digest_enabled: validated.value.digestEnabled }),
            updated_at: now,
          };
          const { error } = await client
            .from("notification_preferences")
            .update(changes)
            .eq("user_id", userId);
          if (error !== null) {
            return {
              ok: false,
              reason: "unavailable",
              message: `Could not save the notification settings: ${error.message}`,
            };
          }
          return {
            ok: true,
            preferences: rowToPreferences({ ...row, ...changes }),
          };
        }
        const inserted: SupabaseNotificationPreferencesInsert = {
          user_id: userId,
          village_key: DEFAULT_VILLAGE_KEY,
          push_enabled: validated.value.pushEnabled ?? false,
          team_queue_push: validated.value.teamQueuePush ?? false,
          digest_enabled: validated.value.digestEnabled ?? false,
          updated_at: now,
        };
        const { error } = await client
          .from("notification_preferences")
          .insert(inserted);
        if (error !== null) {
          return {
            ok: false,
            reason: "unavailable",
            message: `Could not save the notification settings: ${error.message}`,
          };
        }
        return { ok: true, preferences: rowToPreferences(inserted) };
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Could not save the notification settings",
        };
      }
    },

    /** Registers (or refreshes, same endpoint) the caller's subscription. */
    async savePushSubscription(
      input,
    ): Promise<GroundworkSavePushSubscriptionResult> {
      const user = await currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) return offlineRefusal();
      const validated = validateNewPushSubscription(input);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const userId = normalizeIdentity(user.email);
      try {
        const { data, error } = await client
          .from("push_subscriptions")
          .select()
          .eq("endpoint", validated.value.endpoint)
          .eq("user_id", userId);
        if (error !== null) {
          return {
            ok: false,
            reason: "unavailable",
            message: `Could not save the subscription: ${error.message}`,
          };
        }
        const existing = (data ?? [])[0] ?? null;
        if (existing !== null) {
          // Idempotent per endpoint: the re-registration refreshes its keys
          // (and device hint) instead of duplicating the row; created_at
          // keeps the registration's original age.
          const changes: SupabasePushSubscriptionUpdate = {
            p256dh: validated.value.p256dh,
            auth: validated.value.auth,
            user_agent: validated.value.userAgent ?? null,
          };
          const { error: updateError } = await client
            .from("push_subscriptions")
            .update(changes)
            .eq("id", existing.id);
          if (updateError !== null) {
            return {
              ok: false,
              reason: "unavailable",
              message: `Could not save the subscription: ${updateError.message}`,
            };
          }
          return {
            ok: true,
            subscription: rowToSubscription({ ...existing, ...changes }),
          };
        }
        const inserted: SupabasePushSubscriptionInsert = {
          id: newSubscriptionId(),
          user_id: userId,
          village_key: DEFAULT_VILLAGE_KEY,
          endpoint: validated.value.endpoint,
          p256dh: validated.value.p256dh,
          auth: validated.value.auth,
          user_agent: validated.value.userAgent ?? null,
          created_at: new Date().toISOString(),
        };
        const { error: insertError } = await client
          .from("push_subscriptions")
          .insert(inserted);
        if (insertError !== null) {
          // Includes the endpoint-unique collision with ANOTHER owner's
          // registration (RLS hides that row from this owner-only select,
          // so the insert hits 23505) — surfaced as unavailable.
          return {
            ok: false,
            reason: "unavailable",
            message: `Could not save the subscription: ${insertError.message}`,
          };
        }
        return { ok: true, subscription: rowToSubscription(inserted) };
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Could not save the subscription",
        };
      }
    },

    /** The caller's own subscriptions (all their devices), oldest first. */
    async listMyPushSubscriptions(): Promise<GroundworkListPushSubscriptionsResult> {
      const user = await currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) {
        return {
          ok: false,
          reason: "unavailable",
          message: NOTIFICATION_MESSAGES.offlineRead,
        };
      }
      const { data, error } = await client
        .from("push_subscriptions")
        .select()
        .eq("user_id", normalizeIdentity(user.email))
        .order("created_at", { ascending: true });
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not load subscriptions: ${error.message}`,
        };
      }
      return { ok: true, subscriptions: (data ?? []).map(rowToSubscription) };
    },

    /** Unsubscribes one of the caller's subscriptions by id (owner-only). */
    async deletePushSubscription(
      id,
    ): Promise<GroundworkDeletePushSubscriptionResult> {
      const user = await currentUser();
      if (user === null) return signedOut(NOTIFICATION_MESSAGES.signedOut);
      if (!connectivity.online) return offlineRefusal();
      const userId = normalizeIdentity(user.email);
      try {
        // Owner-scoped read first: another owner's row is invisible here
        // exactly as the RLS policy scopes the delete that follows.
        const { data, error } = await client
          .from("push_subscriptions")
          .select()
          .eq("id", id.trim())
          .eq("user_id", userId);
        if (error !== null) {
          return {
            ok: false,
            reason: "unavailable",
            message: `Could not remove the subscription: ${error.message}`,
          };
        }
        const existing = (data ?? [])[0] ?? null;
        if (existing === null) {
          return {
            ok: false,
            reason: "not-found",
            message: NOTIFICATION_MESSAGES.notFound,
          };
        }
        const { error: deleteError } = await client
          .from("push_subscriptions")
          .delete()
          .eq("id", existing.id);
        if (deleteError !== null) {
          return {
            ok: false,
            reason: "unavailable",
            message: `Could not remove the subscription: ${deleteError.message}`,
          };
        }
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Could not remove the subscription",
        };
      }
    },

    /**
     * PM-only "send test digest" (F-077): POSTs the caller's JWT to the
     * deployed daily-digest edge function with mode "test" — the function
     * re-verifies the property-manager role server-side (the create-staff
     * authorization model) and runs the digest for the caller only. The
     * function's report IS the seam's truth: passed through verbatim, with
     * the unexpected-response guard the create-staff path pins.
     */
    async sendTestDigest(): Promise<GroundworkSendTestDigestResult> {
      if (!connectivity.online) return offlineRefusal();
      const { data } = await client.auth.getSession();
      const token = data.session?.access_token;
      if (typeof token !== "string" || token.length === 0) {
        return {
          ok: false,
          reason: "unauthorized",
          message: "Sign in to send a test digest",
        };
      }
      try {
        const response = await fetchFn(
          `${supabaseUrl}/functions/v1/daily-digest`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              apikey: supabaseAnonKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ mode: "test" }),
          },
        );
        const body: unknown = await response.json();
        if (
          body !== null &&
          typeof body === "object" &&
          (body as { ok?: unknown }).ok === true
        ) {
          const report = (body as { report?: unknown }).report;
          if (isDigestReport(report)) {
            return { ok: true, report };
          }
        }
        if (
          body !== null &&
          typeof body === "object" &&
          (body as { ok?: unknown }).ok === false
        ) {
          const refusal = body as {
            reason?: unknown;
            message?: unknown;
          };
          return {
            ok: false,
            reason:
              refusal.reason === "unauthorized" ? "unauthorized" : "unavailable",
            message:
              typeof refusal.message === "string"
                ? refusal.message
                : "The digest service refused the request",
          };
        }
        return {
          ok: false,
          reason: "unavailable",
          message: `Digest service returned an unexpected response (HTTP ${response.status})`,
        };
      } catch {
        return {
          ok: false,
          reason: "unavailable",
          message: "The digest service is unavailable",
        };
      }
    },
  };
}

/** Shape guard for the function's digest report (the seam's truth). */
function isDigestReport(value: unknown): value is GroundworkDigestReport {
  if (value === null || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return (
    typeof report.date === "string" &&
    typeof report.openCount === "number" &&
    typeof report.overdueCount === "number" &&
    Array.isArray(report.entries) &&
    Array.isArray(report.errors)
  );
}
