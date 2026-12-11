// Environment-neutral core of the notify-assignment edge function (F-076):
// the send-path's server side (design doc §7.10(b) lines 166–170 — web push
// for assignment/claim-worthy new tasks). A browser cannot push: this
// function loads the recipients' subscriptions with the SERVICE-role client
// (the RLS bypass is by design per F-074 — the server sends) and dispatches
// through the injected PushSender via the shared core
// (src/notify/notify-assignment.ts), so dev/E2E runs the identical policy
// against a recording double. The request contract, validation, and wiring
// live here; index.ts is the thin Deno wrapper. Deployed only through the
// gated pipeline (design doc §7.13 analogue); the VAPID keys and the
// service-role key are function env config, never embedded in source or the
// app bundle (§8 line 230).
//
// Request:  POST { kind: "assigned" | "team-queue-new-task",
//                  taskId, taskDescription, recipients: string[] }
//           (the production trigger — a Supabase database webhook on the
//           task_events insert — is deploy-side configuration; the human
//           deploy step maps the webhook row to this event shape)
// Response: { ok: true, report } where report is the core's NotifyPushReport
//           (sent/skipped/pruned/errors) — notification failures NEVER
//           become HTTP errors (§3 line 82's best-effort invariant).
import {
  sendNotificationEvent,
  type NotifyPushEvent,
  type NotifyPushReport,
  type PushSender,
} from "../../../src/notify/notify-assignment";

/** The sliver of the service-role supabase-js client the handler uses. */
export interface NotifyAdminClient {
  from(table: string): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): Promise<{
        data: Array<Record<string, unknown>> | null;
        error: { message: string } | null;
      }>;
    };
    delete(): {
      eq(
        column: string,
        value: string,
      ): Promise<{ error: { message: string } | null }>;
    };
  };
}

export interface NotifyAssignmentDeps {
  /** Function env config (Deno.env.get in the wrapper). */
  env: { get(name: string): string | undefined };
  /** Injectable for tests; the wrapper passes the real supabase-js client. */
  createAdminClient(url: string, serviceRoleKey: string): NotifyAdminClient;
  /** Injectable for tests; the wrapper passes the real web-push sender. */
  createSender(vapid: {
    publicKey: string;
    privateKey: string;
  }): PushSender;
  /** Injectable for tests; the wrapper logs to the console. */
  log?(message: string): void;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const KINDS = ["assigned", "team-queue-new-task"];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function invalid(message: string): Response {
  return json({ ok: false, reason: "invalid-input", message }, 400);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

/** Maps a push_subscriptions row (migration 0009) to the core's shape. */
function rowToSubscription(row: Record<string, unknown>) {
  return {
    id: typeof row.id === "string" ? row.id : "",
    userId: typeof row.user_id === "string" ? row.user_id : "",
    villageKey: typeof row.village_key === "string" ? row.village_key : "",
    endpoint: typeof row.endpoint === "string" ? row.endpoint : "",
    p256dh: typeof row.p256dh === "string" ? row.p256dh : "",
    auth: typeof row.auth === "string" ? row.auth : "",
    createdAt: typeof row.created_at === "string" ? row.created_at : "",
    ...(typeof row.user_agent === "string" && row.user_agent.length > 0
      ? { userAgent: row.user_agent }
      : {}),
  };
}

export async function handleNotifyAssignmentRequest(
  request: Request,
  deps: NotifyAssignmentDeps,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return json(
      { ok: false, reason: "unavailable", message: "Method not allowed" },
      405,
    );
  }

  // Server-to-server trigger (the deploy-side database webhook): when the
  // webhook secret is configured it must match; unset keeps local Supabase
  // dev/E2E usable (deploy enablement sets it — a human step, §7.13).
  const webhookSecret = deps.env.get("NOTIFY_WEBHOOK_SECRET");
  if (webhookSecret !== undefined && webhookSecret.length > 0) {
    const presented = (request.headers.get("Authorization") ?? "").replace(
      /^Bearer\s+/i,
      "",
    );
    if (presented !== webhookSecret) {
      return json(
        { ok: false, reason: "unauthorized", message: "Not authorized" },
        401,
      );
    }
  }

  const serviceRoleKey = deps.env.get("SUPABASE_ADMIN_KEY");
  if (serviceRoleKey === undefined || serviceRoleKey.length === 0) {
    return json(
      {
        ok: false,
        reason: "unavailable",
        message: "Notification service is not configured",
      },
      500,
    );
  }
  const projectUrl = deps.env.get("SUPABASE_URL") ??
    new URL(request.url).origin;
  const admin = deps.createAdminClient(projectUrl, serviceRoleKey);

  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== "object") {
    return invalid("Malformed request");
  }
  const record = body as Record<string, unknown>;
  const kind = record.kind;
  const taskId = nonEmptyString(record.taskId);
  const taskDescription = typeof record.taskDescription === "string"
    ? record.taskDescription
    : "";
  const recipients = Array.isArray(record.recipients)
    ? record.recipients
      .map((recipient) =>
        typeof recipient === "string" ? recipient.trim().toLowerCase() : ""
      )
      .filter((recipient) => recipient.length > 0)
    : [];
  if (typeof kind !== "string" || !KINDS.includes(kind)) {
    return invalid("Unknown notification kind");
  }
  if (taskId === null) {
    return invalid("A taskId is required");
  }
  if (recipients.length === 0) {
    return invalid("At least one recipient is required");
  }
  const event: NotifyPushEvent = {
    kind: kind as NotifyPushEvent["kind"],
    taskId,
    taskDescription,
    recipients,
  };

  const vapidPublicKey = deps.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivateKey = deps.env.get("VAPID_PRIVATE_KEY");
  const configured = vapidPublicKey !== undefined &&
    vapidPublicKey.length > 0 &&
    vapidPrivateKey !== undefined &&
    vapidPrivateKey.length > 0;

  const report: NotifyPushReport = await sendNotificationEvent(event, {
    vapidConfigured: () => configured,
    getPreferences: async (userId) => {
      const { data, error } = await admin
        .from("notification_preferences")
        .select("team_queue_push")
        .eq("user_id", userId);
      if (error !== null) {
        throw new Error(
          `Could not load preferences for ${userId}: ${error.message}`,
        );
      }
      const row = (data ?? [])[0];
      return row === undefined ? null : { teamQueuePush: row.team_queue_push === true };
    },
    listSubscriptions: async (userId) => {
      const { data, error } = await admin
        .from("push_subscriptions")
        .select("*")
        .eq("user_id", userId);
      if (error !== null) {
        throw new Error(
          `Could not load subscriptions for ${userId}: ${error.message}`,
        );
      }
      return (data ?? []).map(rowToSubscription);
    },
    deleteSubscription: async (subscriptionId) => {
      const { error } = await admin
        .from("push_subscriptions")
        .delete()
        .eq("id", subscriptionId);
      if (error !== null) {
        throw new Error(
          `Could not prune subscription ${subscriptionId}: ${error.message}`,
        );
      }
    },
    sender: configured
      ? deps.createSender({
        publicKey: vapidPublicKey as string,
        privateKey: vapidPrivateKey as string,
      })
      : // Never called while vapidConfigured() is false; failing loudly
        // beats silently "succeeding" if the core contract ever drifts.
      {
        send: async () => {
          throw new Error("Push sender used without VAPID configuration");
        },
      },
    log: (message) => deps.log?.(message),
  });

  return json({ ok: true, report });
}
