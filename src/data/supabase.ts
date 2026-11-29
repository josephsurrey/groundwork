import type { DataProviderConfig, GroundworkData, GroundworkSignInResult } from "./types";

/**
 * Supabase-backed provider (F-001 skeleton). Selected only when
 * VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY are both present — selection
 * lives in src/data/index.ts, and the env values stay outside the repo
 * (secret-scan enforces).
 *
 * The real supabase-js client is wired in F-002 (signIn/signOut/getSession/
 * onAuthChange per F-002's spec). Until then the adapter reports every
 * sign-in as unavailable exactly like the stub, so an environment with
 * credentials still boots cleanly and the login skeleton behaves the same.
 */
export function createSupabaseData(config: DataProviderConfig): GroundworkData {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error(
      "Supabase data provider selected without VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY",
    );
  }

  const unavailable = (): GroundworkSignInResult => ({
    ok: false,
    reason: "unavailable",
    message: "Sign-in is not available yet",
  });

  return {
    auth: {
      signIn: () => Promise.resolve(unavailable()),
      signOut: () => Promise.resolve(),
      getSession: () => Promise.resolve(null),
      onAuthChange: () => () => {},
    },
  };
}
