import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import type {
  DataProviderConfig,
  GroundworkAccounts,
  GroundworkCreateAccountResult,
  GroundworkData,
  GroundworkRole,
  GroundworkSession,
  GroundworkSetAccountEnabledResult,
  GroundworkSignInResult,
  GroundworkListAccountsResult,
} from "./types";
import { GROUNDWORK_ROLES } from "./types";

/**
 * The slice of supabase-js the adapter uses, declared structurally so tests
 * can inject a deterministic mock client (F-002 spec: no network in tests).
 * The real @supabase/supabase-js client satisfies this shape.
 */
export interface SupabaseAuthClient {
  auth: {
    signInWithPassword(credentials: {
      email: string;
      password: string;
    }): Promise<{
      data: { session: SupabaseAuthSession | null };
      error: SupabaseAuthErrorLike | null;
    }>;
    signOut(): Promise<{ error: SupabaseAuthErrorLike | null }>;
    getSession(): Promise<{
      data: { session: SupabaseAuthSession | null };
      error: SupabaseAuthErrorLike | null;
    }>;
    onAuthStateChange(
      callback: (event: string, session: SupabaseAuthSession | null) => void,
    ): { data: { subscription: { unsubscribe(): void } } };
  };
}

export interface SupabaseAuthSession {
  user: {
    email?: string;
    /** Admin-only (never self-editable) — the role authorization source. */
    app_metadata?: Record<string, unknown>;
    user_metadata?: Record<string, unknown>;
  };
  /** The caller's JWT; sent to the create-staff function (F-003). */
  access_token?: string;
}

interface SupabaseAuthErrorLike {
  message: string;
  status?: number;
}

export interface SupabaseAdapterDeps {
  /** Injectable for tests; defaults to the real supabase-js createClient. */
  createClient?: (supabaseUrl: string, anonKey: string) => SupabaseAuthClient;
  /** Injectable for tests; defaults to global fetch (F-003 edge calls). */
  fetchFn?: typeof fetch;
}

/**
 * Supabase-backed provider (F-002): email + password sign-in via
 * supabase-js Auth (design doc §7.12 — app-managed accounts, no Google
 * sign-in). Selected only when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
 * are both present — selection lives in src/data/index.ts, and the env
 * values stay outside the repo (secret-scan enforces).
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
export function createSupabaseData(
  config: DataProviderConfig,
  deps: SupabaseAdapterDeps = {},
): GroundworkData {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error(
      "Supabase data provider selected without VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY",
    );
  }

  const createClient =
    deps.createClient ??
    ((url: string, anonKey: string) => createSupabaseJsClient(url, anonKey));
  const client = createClient(config.supabaseUrl, config.supabaseAnonKey);
  const fetchFn = deps.fetchFn ?? fetch;
  // Captured so narrowing survives into the closures below.
  const supabaseUrl = config.supabaseUrl;
  const supabaseAnonKey = config.supabaseAnonKey;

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

  return {
    accounts,
    auth: {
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
    },
  };
}
