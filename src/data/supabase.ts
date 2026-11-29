import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import type {
  DataProviderConfig,
  GroundworkData,
  GroundworkRole,
  GroundworkSession,
  GroundworkSignInResult,
} from "./types";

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
    user_metadata?: Record<string, unknown>;
  };
}interface SupabaseAuthErrorLike {
  message: string;
  status?: number;
}

export interface SupabaseAdapterDeps {
  /** Injectable for tests; defaults to the real supabase-js createClient. */
  createClient?: (supabaseUrl: string, anonKey: string) => SupabaseAuthClient;
}

const ROLES: GroundworkRole[] = [
  "property-manager",
  "gardening-team",
  "lawn-team",
];

/**
 * Supabase-backed provider (F-002): email + password sign-in via
 * supabase-js Auth (design doc §7.12 — app-managed accounts, no Google
 * sign-in). Selected only when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
 * are both present — selection lives in src/data/index.ts, and the env
 * values stay outside the repo (secret-scan enforces).
 *
 * supabase-js persists its own session (device-local by default), so the
 * adapter does not add a second persistence layer. Roles arrive in
 * user_metadata (set at account creation, F-003); until then the fallback
 * only covers accounts created by hand in the Supabase dashboard.
 * Disabled accounts cannot sign in through Supabase Auth at all, so any
 * session that resolves is treated as enabled.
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

  function roleFromMetadata(value: unknown): GroundworkRole {
    return ROLES.find((role) => role === value) ?? "gardening-team";
  }

  function mapSession(sbSession: SupabaseAuthSession): GroundworkSession {
    const email = sbSession.user.email ?? "";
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
        role: roleFromMetadata(metadata.role),
        enabled: true,
      },
    };
  }

  return {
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
