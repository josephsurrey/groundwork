// Environment-neutral core of the create-staff edge function (F-003): the
// full request contract and handling, with the admin client and env config
// injected so the web test suite can exercise it with mocked HTTP (the gates
// have no Deno runtime). index.ts is the thin Deno wrapper. Deployed only
// through the gated pipeline (design doc §7.13 analogue); the privileged
// admin key is read from function env config at runtime and never embedded
// in this source or the app bundle.
//
// Request:  POST { action: "create" | "list" | "set-enabled", ...payload }
//           Authorization: Bearer <caller's Supabase JWT>
// Response: the same result shapes as the app's GroundworkAccounts seam
//           (ok/reason/message), so the adapter can pass them through.
//
// Authorization model (Amendment 2026-11-30): the caller must carry
// app_metadata.role === "property-manager". user_metadata is editable by the
// signed-in user themselves (Supabase self-service profile update), so it
// can never authorize a privileged action — any caller without
// app_metadata.role set is denied.

export interface CreateStaffUser {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
  app_metadata?: Record<string, unknown> | null;
  banned_until?: string | null;
}

export interface CreateStaffAdminError {
  message: string;
  status?: number;
}

export interface CreateStaffAdminClient {
  auth: {
    getUser(
      token: string,
    ): Promise<{
      data: { user: CreateStaffUser | null };
      error: CreateStaffAdminError | null;
    }>;
    admin: {
      listUsers(params: { page: number; perPage: number }): Promise<{
        data: { users: CreateStaffUser[] };
        error: CreateStaffAdminError | null;
      }>;
      createUser(init: {
        email: string;
        password: string;
        email_confirm?: boolean;
        user_metadata?: Record<string, unknown>;
        app_metadata?: Record<string, unknown>;
      }): Promise<{
        data: { user: CreateStaffUser | null };
        error: CreateStaffAdminError | null;
      }>;
      updateUserById(
        id: string,
        attributes: { ban_duration: string },
      ): Promise<{
        data: { user: CreateStaffUser | null };
        error: CreateStaffAdminError | null;
      }>;
    };
  };
}

export interface CreateStaffDeps {
  /** Function env config (Deno.env.get in the wrapper). */
  env: { get(name: string): string | undefined };
  /** Injectable for tests; the wrapper passes the real supabase-js client. */
  createAdminClient(url: string, adminKey: string): CreateStaffAdminClient;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ROLES = ["property-manager", "gardening-team", "lawn-team"];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Minimum password length matches the app-side validation (F-003 spec).
const MIN_PASSWORD_LENGTH = 8;
// Indefinite disable maps to a very long ban; enabling clears it. GoTrue has
// no "ban forever" literal, and §7.17 forbids deletion, so ban/disable it is.
const DISABLE_BAN_DURATION = "876000h";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

const denied = (message: string, status: number): Response =>
  json({ ok: false, reason: "unauthorized", message }, status);

const invalid = (message: string): Response =>
  json({ ok: false, reason: "invalid-input", message }, 400);

/** Maps a Supabase auth user to the seam's GroundworkUser shape. */
function mapUser(user: CreateStaffUser): Record<string, unknown> {
  const email = user.email ?? "";
  const appMetadata = user.app_metadata ?? {};
  const metadata = user.user_metadata ?? {};
  const rawName = metadata.display_name;
  return {
    email,
    displayName:
      typeof rawName === "string" && rawName.trim().length > 0
        ? rawName.trim()
        : email.split("@")[0],
    // app_metadata is the authoritative role source (Amendment 2026-11-30);
    // user_metadata.role is self-editable and only a display fallback for
    // hand-created dashboard accounts.
    role:
      ROLES.find((role) => role === (appMetadata.role ?? metadata.role)) ??
      "gardening-team",
    enabled: !user.banned_until,
  };
}

export async function handleCreateStaffRequest(
  request: Request,
  deps: CreateStaffDeps,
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

  // Env-only privileged key (never committed; see header comment).
  const adminKey = deps.env.get("STAFF_ADMIN_KEY");
  if (adminKey === undefined || adminKey.length === 0) {
    return json(
      {
        ok: false,
        reason: "unavailable",
        message: "Account service is not configured",
      },
      500,
    );
  }
  const projectUrl = deps.env.get("SUPABASE_URL") ??
    new URL(request.url).origin;
  const admin = deps.createAdminClient(projectUrl, adminKey);

  // 1. Verify the caller's JWT.
  const token = (request.headers.get("Authorization") ?? "").replace(
    /^Bearer\s+/i,
    "",
  );
  if (token.length === 0) {
    return denied(
      "Sign in as the property manager to manage staff accounts",
      401,
    );
  }
  const { data: caller, error: callerError } = await admin.auth.getUser(token);
  if (callerError !== null || caller.user === null) {
    return denied(
      "Sign in as the property manager to manage staff accounts",
      401,
    );
  }

  // 2. Verify the caller's role is property-manager (§7.12), from
  // app_metadata only — user_metadata is self-editable, so it can never
  // authorize a privileged action (Amendment 2026-11-30).
  const appMetadata = caller.user.app_metadata ?? {};
  if (appMetadata.role !== "property-manager") {
    return denied("Only the property manager can manage staff accounts", 403);
  }

  // 3. Dispatch the action.
  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== "object") {
    return invalid("Malformed request");
  }
  const action = (body as Record<string, unknown>).action;

  if (action === "list") {
    const { data, error } = await admin.auth.admin.listUsers({
      page: 1,
      perPage: 1000,
    });
    if (error !== null) {
      return json({ ok: false, reason: "unavailable", message: error.message }, 502);
    }
    return json({ ok: true, accounts: data.users.map(mapUser) });
  }

  if (action === "create") {
    const record = body as Record<string, unknown>;
    const email = typeof record.email === "string"
      ? record.email.trim().toLowerCase()
      : "";
    const displayName = typeof record.displayName === "string"
      ? record.displayName.trim()
      : "";
    const password = typeof record.password === "string" ? record.password : "";
    const role = record.role;
    if (!EMAIL_PATTERN.test(email)) return invalid("Enter a valid email address");
    if (displayName.length === 0) return invalid("Enter a display name");
    if (!ROLES.includes(role as never)) return invalid("Choose a role");
    if (password.length < MIN_PASSWORD_LENGTH) {
      return invalid("Password must be at least 8 characters");
    }
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      // Accounts created by the PM are usable immediately — no email
      // round-trip (F-003 spec design decision).
      email_confirm: true,
      // The role is authorization material, so it goes into admin-only
      // app_metadata; user_metadata carries display data only (Amendment
      // 2026-11-30).
      user_metadata: { display_name: displayName },
      app_metadata: { role },
    });
    if (error !== null) {
      const duplicate = error.status === 422 ||
        /already/i.test(error.message);
      return json(
        duplicate
          ? {
            ok: false,
            reason: "duplicate-email",
            message: "An account with this email already exists",
          }
          : { ok: false, reason: "unavailable", message: error.message },
        duplicate ? 409 : 502,
      );
    }
    if (data.user === null) {
      return json(
        {
          ok: false,
          reason: "unavailable",
          message: "Account creation returned no user",
        },
        502,
      );
    }
    return json({ ok: true, account: mapUser(data.user) }, 201);
  }

  if (action === "set-enabled") {
    const record = body as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim().toLowerCase() : "";
    const enabled = record.enabled === true;
    if (id.length === 0) return invalid("An account id is required");
    const { data: listed, error: listError } = await admin.auth.admin.listUsers(
      { page: 1, perPage: 1000 },
    );
    if (listError !== null) {
      return json(
        { ok: false, reason: "unavailable", message: listError.message },
        502,
      );
    }
    const target = listed.users.find(
      (user) => (user.email ?? "").toLowerCase() === id,
    );
    if (target === undefined) {
      return json(
        {
          ok: false,
          reason: "not-found",
          message: "No account found for this email",
        },
        404,
      );
    }
    const { data, error } = await admin.auth.admin.updateUserById(target.id, {
      ban_duration: enabled ? "none" : DISABLE_BAN_DURATION,
    });
    if (error !== null || data.user === null) {
      return json(
        { ok: false, reason: "unavailable", message: error?.message ?? "No user returned" },
        502,
      );
    }
    return json({ ok: true, account: mapUser(data.user) });
  }

  return invalid("Unknown action");
}
