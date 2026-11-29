// Edge function: create-staff (F-003) — staff account management for the
// property manager. Deployed only through the gated pipeline (design doc
// §7.13 analogue); the privileged admin key is read from function env config
// at runtime and never embedded in this source or the app bundle. Deploy
// step (human setup): supabase secrets set STAFF_ADMIN_KEY=<project admin
// key>, then deploy this function.
//
// Request:  POST { action: "create" | "list" | "set-enabled", ...payload }
//           Authorization: Bearer <caller's Supabase JWT>
// Response: the same result shapes as the app's GroundworkAccounts seam
//           (ok/reason/message), so the adapter can pass them through.
import { createClient } from "npm:@supabase/supabase-js@2";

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

interface ManagedUser {
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
  banned_until?: string | null;
}

/** Maps a Supabase auth user to the seam's GroundworkUser shape. */
function mapUser(user: ManagedUser): Record<string, unknown> {
  const email = user.email ?? "";
  const metadata = user.user_metadata ?? {};
  const rawName = metadata.display_name;
  return {
    email,
    displayName:
      typeof rawName === "string" && rawName.trim().length > 0
        ? rawName.trim()
        : email.split("@")[0],
    role: ROLES.find((role) => role === metadata.role) ?? "gardening-team",
    enabled: !user.banned_until,
  };
}

Deno.serve(async (request) => {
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
  const adminKey = Deno.env.get("STAFF_ADMIN_KEY");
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
  const projectUrl = Deno.env.get("SUPABASE_URL") ??
    new URL(request.url).origin;
  const admin = createClient(projectUrl, adminKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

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

  // 2. Verify the caller's role is property-manager (§7.12).
  const metadata = caller.user.user_metadata ?? {};
  const appMetadata = caller.user.app_metadata ?? {};
  const callerRole = appMetadata.role ?? metadata.role;
  if (callerRole !== "property-manager") {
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
      user_metadata: { display_name: displayName, role },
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
});
