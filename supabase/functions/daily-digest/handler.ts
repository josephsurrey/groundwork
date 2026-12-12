// Environment-neutral core of the daily-digest edge function (F-077): the
// scheduled send-path's server side (design doc §7.10(c) lines 166–170 — the
// daily email digest to the PM: open/overdue counts). The digest dispatch,
// count computation, and §7.7 PII rule live in the shared core
// (src/notify/daily-digest.ts); this handler carries the request contract,
// authorization, and wiring, with the admin client and env config injected
// so the web test suite can exercise it with doubles (the gates have no Deno
// runtime). index.ts is the thin Deno wrapper. Deployed only through the
// gated pipeline (design doc §7.13 analogue).
//
// Request:  POST (no body)            — the scheduled trigger: the deploy-side
//                                       Supabase cron (pg_cron + pg_net) runs
//                                       the digest for every PM daily.
//           POST { mode: "test" }     — the settings screen's PM-only
//                                       "send test digest" (deliverable 3):
//                                       the caller's JWT authorizes, the PM
//                                       role is re-verified server-side (the
//                                       create-staff model), and the run is
//                                       restricted to the caller.
// Authorization: the scheduled trigger carries the DIGEST_WEBHOOK_SECRET
// bearer once deploy enablement sets it (unset keeps local Supabase dev/E2E
// usable — the F-076 posture, loudly warned in the wrapper). The test path
// verifies the caller's JWT via the service-role auth API; user_metadata is
// self-editable, so app_metadata.role is the only authority (Amendment
// 2026-11-30).
// Response: { ok: true, report } where report is the core's digest report
// (counts + per-recipient sent/skipped outcomes) — notification failures
// NEVER become HTTP errors beyond the run itself (§3 line 82's best-effort
// invariant): the report records them.
import {
  runDailyDigest,
  type DailyDigestDeps,
  type DigestCandidate,
  type DigestTaskRead,
} from "../../../src/notify/daily-digest";
import type { EmailSender } from "../../../src/notify/email-sender";
import { normalizeIdentity } from "../../../src/data/task-validation";

/** The sliver of a Supabase auth user the handler reads. */
export interface DigestAuthUser {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
  app_metadata?: Record<string, unknown> | null;
  banned_until?: string | null;
}

export interface DailyDigestAdminClient {
  auth: {
    getUser(
      token: string,
    ): Promise<{
      data: { user: DigestAuthUser | null };
      error: { message: string } | null;
    }>;
    admin: {
      listUsers(params: { page: number; perPage: number }): Promise<{
        data: { users: DigestAuthUser[] };
        error: { message: string } | null;
      }>;
    };
  };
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
  };
}

export interface DailyDigestFunctionDeps {
  /** Function env config (Deno.env.get in the wrapper). */
  env: { get(name: string): string | undefined };
  /** Injectable for tests; the wrapper passes the real supabase-js client. */
  createAdminClient(url: string, serviceRoleKey: string): DailyDigestAdminClient;
  /** Injectable for tests; the wrapper passes the Resend-compatible sender. */
  createSender(config: { apiKey: string; from: string }): EmailSender;
  /**
   * The run's clock (AC 3's mocked clock); defaults to the real one. The
   * digest date is the clock's ISO date — the counts' "today".
   */
  now?(): string;
  /** Injectable for tests; the wrapper logs to the console. */
  log?(message: string): void;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const PROPERTY_MANAGER_ROLE = "property-manager";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

/** Maps a Supabase auth user to the role the core skips on (create-staff's
 * mapUser rule: app_metadata is authoritative, user_metadata display-only). */
function roleOf(user: DigestAuthUser): string {
  const appMetadata = user.app_metadata ?? {};
  const metadata = user.user_metadata ?? {};
  const role = appMetadata.role ?? metadata.role;
  return typeof role === "string" ? role : "";
}

/** A disabled (banned) account receives nothing — not a candidate. */
function isDeliverable(user: DigestAuthUser): boolean {
  return !user.banned_until;
}

export async function handleDailyDigestRequest(
  request: Request,
  deps: DailyDigestFunctionDeps,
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

  const serviceRoleKey = deps.env.get("SUPABASE_ADMIN_KEY");
  if (serviceRoleKey === undefined || serviceRoleKey.length === 0) {
    return json(
      {
        ok: false,
        reason: "unavailable",
        message: "Digest service is not configured",
      },
      500,
    );
  }
  const projectUrl = deps.env.get("SUPABASE_URL") ??
    new URL(request.url).origin;
  const admin = deps.createAdminClient(projectUrl, serviceRoleKey);

  const body: unknown = await request.json().catch(() => null);
  const isTest = body !== null &&
    typeof body === "object" &&
    (body as Record<string, unknown>).mode === "test";

  let candidates: Array<{ email: string; role: string }>;
  if (isTest) {
    // The on-demand path: the caller's JWT authorizes, the PM role is
    // re-verified server-side, and the run covers the caller only.
    const presented = (request.headers.get("Authorization") ?? "").replace(
      /^Bearer\s+/i,
      "",
    );
    if (presented.length === 0) {
      return json(
        { ok: false, reason: "unauthorized", message: "Not authorized" },
        401,
      );
    }
    const { data, error } = await admin.auth.getUser(presented);
    const user = error === null ? data.user : null;
    if (user === null || !isDeliverable(user)) {
      return json(
        { ok: false, reason: "unauthorized", message: "Not authorized" },
        401,
      );
    }
    // Amendment 2026-11-30: the caller's role comes from app_metadata ONLY —
    // user_metadata is self-editable, so it can never authorize a privileged
    // action (the create-staff caller-gate rule; roleOf's display fallback is
    // for mapping, never for this gate).
    const appMetadata = user.app_metadata ?? {};
    if (appMetadata.role !== PROPERTY_MANAGER_ROLE) {
      return json(
        {
          ok: false,
          reason: "unauthorized",
          message: "Only the property manager can send a test digest",
        },
        403,
      );
    }
    candidates = [
      {
        // F-025: the canonical stored identity is trim + lowercase — the
        // preferences row is keyed by the normalized form, so the lookup
        // (readDigestEnabled) and the send's recipient must both use it.
        email: normalizeIdentity(
          typeof user.email === "string" ? user.email : "",
        ),
        role: roleOf(user),
      },
    ];
  } else {
    // The scheduled path: deploy-side cron with the webhook secret (the
    // F-076 posture — unset keeps local dev usable; the wrapper warns).
    const webhookSecret = deps.env.get("DIGEST_WEBHOOK_SECRET");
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
    const { data, error } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (error !== null) {
      return json(
        {
          ok: false,
          reason: "unavailable",
          message: `Could not list accounts: ${error.message}`,
        },
        500,
      );
    }
    candidates = (data?.users ?? [])
      .filter(isDeliverable)
      .map((user) => ({
        // F-025 canonical identity (see the test path above): the
        // preferences row is keyed by normalizeIdentity(email).
        email: normalizeIdentity(
          typeof user.email === "string" ? user.email : "",
        ),
        role: roleOf(user),
      }));
  }

  // Deliverable 2: the Resend-compatible sender is selected ONLY when the
  // API-key env is present. The key and the verified-domain sender address
  // are function env config (§8 lines 230–231 — the human setup step),
  // never source or the app bundle.
  const resendApiKey = deps.env.get("RESEND_API_KEY");
  const configured = resendApiKey !== undefined && resendApiKey.length > 0;
  const from = deps.env.get("RESEND_FROM") ??
    "Groundwork <grounds@groundwork.test>";

  const digestDeps: DailyDigestDeps = {
    now: deps.now ?? (() => new Date().toISOString()),
    listDigestCandidates: async () => {
      // Preference resolution happens INSIDE the core's never-throw
      // boundary: a failing preferences read lands in the report's errors
      // (HTTP stays 200) instead of killing the scheduled run.
      const resolved: DigestCandidate[] = [];
      for (const candidate of candidates) {
        resolved.push({
          ...candidate,
          digestEnabled: await readDigestEnabled(admin, candidate.email),
        });
      }
      return resolved;
    },
    listTasks: async () => {
      // One village per deployment (§7.15 phase 1); the read carries the
      // resident requester's name ONLY so the core's §7.7 exclusion stays
      // assertable — the body never renders it.
      const { data, error } = await admin
        .from("tasks")
        .select("description, status, scheduled_for, resident_requester_name")
        .eq("village_key", "village-1");
      if (error !== null) {
        throw new Error(`Could not read tasks: ${error.message}`);
      }
      return (data ?? []).map(rowToTaskRead);
    },
    emailConfigured: () => configured,
    sender: configured
      ? deps.createSender({ apiKey: resendApiKey as string, from })
      : // Never called while emailConfigured() is false; failing loudly
        // beats silently "succeeding" if the core contract ever drifts.
      {
        send: async () => {
          throw new Error("Email sender used without provider configuration");
        },
      },
    log: (message) => deps.log?.(message),
  };

  const report = await runDailyDigest(digestDeps);
  return json({ ok: true, report });
}

/** Maps a tasks row (0001/0007) to the core's read shape. */
function rowToTaskRead(row: Record<string, unknown>): DigestTaskRead {
  const read: DigestTaskRead = {
    description: typeof row.description === "string" ? row.description : "",
    status: typeof row.status === "string" ? row.status : "",
  };
  if (typeof row.scheduled_for === "string" && row.scheduled_for.length > 0) {
    read.scheduledFor = row.scheduled_for;
  }
  if (
    typeof row.resident_requester_name === "string" &&
    row.resident_requester_name.length > 0
  ) {
    read.residentName = row.resident_requester_name;
  }
  return read;
}

/** The caller's stored digest_enabled, or the false default when no row
 * exists (§3 — the stub's defaultPreferences rule, mirrored server-side). */
async function readDigestEnabled(
  admin: DailyDigestAdminClient,
  userId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("notification_preferences")
    .select("digest_enabled")
    .eq("user_id", userId);
  if (error !== null) {
    throw new Error(
      `Could not load preferences for ${userId}: ${error.message}`,
    );
  }
  const row = (data ?? [])[0];
  return row !== undefined && row.digest_enabled === true;
}
