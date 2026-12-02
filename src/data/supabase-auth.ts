import { GROUNDWORK_ROLES } from "./types";
import type {
  GroundworkAccounts,
  GroundworkAuth,
  GroundworkCreateAccountResult,
  GroundworkListAccountsResult,
  GroundworkRole,
  GroundworkSession,
  GroundworkSetAccountEnabledResult,
  GroundworkSignInResult,
  GroundworkUser,
} from "./types";
import type { SupabaseAuthSession, SupabaseDataClient } from "./supabase-client";

/**
 * The client/auth seam's dependencies (F-003, F-007): the client and the
 * create-staff edge-function plumbing the accounts and auth methods call
 * through. supabaseUrl/AnonKey are captured from the provider config so
 * narrowing survives into the closures (the config field is optional).
 */
export interface SupabaseAuthDeps {
  client: SupabaseDataClient;
  /** Injectable for tests; defaults to global fetch (F-003 edge calls). */
  fetchFn: typeof fetch;
  supabaseUrl: string;
  supabaseAnonKey: string;
}

/** The accounts adapter, the auth methods, and the signed-in-user reader. */
export interface SupabaseAuthSlice {
  accounts: GroundworkAccounts;
  auth: GroundworkAuth;
  currentUser(): Promise<GroundworkUser | null>;
}

function roleFromMetadata(value: unknown): GroundworkRole {
  return GROUNDWORK_ROLES.find((role) => role === value) ?? "gardening-team";
}

function mapSession(sbSession: SupabaseAuthSession): GroundworkSession {
  const email = sbSession.user.email ?? "";
  const appMetadata = sbSession.user.app_metadata ?? {};
  const metadata = sbSession.user.user_metadata ?? {};
  const rawName = metadata.display_name;
  const displayName =
    typeof rawName === "string" && rawName.trim().length > 0
      ? rawName.trim()
      : email.split("@")[0];
  return {
    user: {
      email,
      displayName,
      // app_metadata is the authoritative role source (Amendment
      // 2026-11-30): user_metadata.role is self-editable and only a
      // display fallback for hand-created dashboard accounts.
      role: roleFromMetadata(appMetadata.role ?? metadata.role),
      enabled: true,
    },
  };
}

/**
 * Supabase-backed auth + accounts (F-002, F-003): email + password sign-in
 * via supabase-js Auth (design doc §7.12 — app-managed accounts, no Google
 * sign-in) and the PM-only staff-account management calls.
 *
 * supabase-js persists its own session (device-local by default), so the
 * adapter does not add a second persistence layer. Roles are read from
 * app_metadata — admin-only, written by the create-staff function, and the
 * same authoritative source the function authorizes against (Amendment
 * 2026-11-30; user_metadata is self-editable, so its role is display-only).
 * The user_metadata fallback covers accounts created by hand in the
 * Supabase dashboard. Disabled accounts cannot sign in through Supabase
 * Auth at all, so any session that resolves is treated as enabled.
 */
export function createSupabaseAuth(deps: SupabaseAuthDeps): SupabaseAuthSlice {
  const { client, fetchFn, supabaseUrl, supabaseAnonKey } = deps;

  /**
   * Calls the deployed create-staff edge function (F-003). The caller's own
   * JWT authorizes the request; the function re-verifies the property-manager
   * role server-side and uses its env-configured admin key — no privileged
   * credential ever reaches the browser. Responses mirror the seam's result
   * shapes exactly.
   */
  async function callCreateStaff(
    payload: Record<string, unknown>,
  ): Promise<
    | GroundworkCreateAccountResult
    | GroundworkListAccountsResult
    | GroundworkSetAccountEnabledResult
  > {
    const { data } = await client.auth.getSession();
    const token = data.session?.access_token;
    if (typeof token !== "string" || token.length === 0) {
      return {
        ok: false,
        reason: "unauthorized",
        message: "Sign in as the property manager to manage staff accounts",
      };
    }
    try {
      const response = await fetchFn(
        `${supabaseUrl}/functions/v1/create-staff`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: supabaseAnonKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );
      const body: unknown = await response.json();
      if (
        body === null ||
        typeof body !== "object" ||
        typeof (body as { ok?: unknown }).ok !== "boolean"
      ) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Account service returned an unexpected response (HTTP ${response.status})`,
        };
      }
      return body as
        | GroundworkCreateAccountResult
        | GroundworkListAccountsResult
        | GroundworkSetAccountEnabledResult;
    } catch {
      return {
        ok: false,
        reason: "unavailable",
        message: "The account service is unavailable",
      };
    }
  }

  const accounts: GroundworkAccounts = {
    listAccounts: () =>
      callCreateStaff({ action: "list" }) as Promise<GroundworkListAccountsResult>,
    createAccount: (input) =>
      callCreateStaff({
        action: "create",
        email: input.email,
        password: input.password,
        displayName: input.displayName,
        role: input.role,
      }) as Promise<GroundworkCreateAccountResult>,
    setAccountEnabled: (id, enabled) =>
      callCreateStaff({
        action: "set-enabled",
        id,
        enabled,
      }) as Promise<GroundworkSetAccountEnabledResult>,
  };

  /**
   * Reads the signed-in user, or null when signed out. getSession reads the
   * locally persisted session — no network call — so every signed-out
   * refusal happens before any request (F-007; F-021 adds the role for the
   * PM-only methods).
   */
  async function currentUser(): Promise<GroundworkUser | null> {
    const { data } = await client.auth.getSession();
    return data.session === null ? null : mapSession(data.session).user;
  }

  const auth: GroundworkAuth = {
    async signIn(email, password): Promise<GroundworkSignInResult> {
      const { data, error } = await client.auth.signInWithPassword({
        email,
        password,
      });
      if (error !== null) {
        // A 4xx from the auth endpoint means the credentials or account
        // were rejected (unknown email, wrong password, unconfirmed or
        // banned account) — same user-facing reason as the stub.
        if (
          typeof error.status === "number" &&
          error.status >= 400 &&
          error.status < 500
        ) {
          return {
            ok: false,
            reason: "invalid-credentials",
            message: "Invalid email or password",
          };
        }
        return {
          ok: false,
          reason: "unavailable",
          message: `Sign-in is unavailable: ${error.message}`,
        };
      }
      if (data.session === null) {
        return {
          ok: false,
          reason: "unavailable",
          message: "Sign-in returned no session",
        };
      }
      return { ok: true, session: mapSession(data.session) };
    },

    async signOut(): Promise<void> {
      await client.auth.signOut();
    },

    async getSession(): Promise<GroundworkSession | null> {
      const { data } = await client.auth.getSession();
      return data.session === null ? null : mapSession(data.session);
    },

    onAuthChange(listener): () => void {
      const { data } = client.auth.onAuthStateChange(
        (_event, sbSession) => {
          listener(sbSession === null ? null : mapSession(sbSession));
        },
      );
      return () => {
        data.subscription.unsubscribe();
      };
    },
  };

  return { accounts, auth, currentUser };
}
