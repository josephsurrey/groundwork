import type { GroundworkData, GroundworkSignInResult } from "./types";

/**
 * Stub provider: in-memory, deterministic, no network and no storage. The
 * default whenever Supabase env config is absent — used by vitest and the
 * E2E harness so agent runs stay free and never touch live data (design
 * doc §6).
 *
 * F-001 skeleton: sign-in is intentionally not wired yet, so every attempt
 * reports "unavailable" and the login screen shows its not-available
 * message. F-002 populates seeded fixture users and a localStorage-backed
 * session. The isolated-data-dir hook (DataProviderConfig.backendUrl) stays
 * unused here by design.
 */
export function createStubData(): GroundworkData {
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
