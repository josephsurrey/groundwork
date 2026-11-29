/**
 * Groundwork data seam — the single typed boundary for all app data and auth
 * access (decision recorded in the design doc Amendment record, 2026-11-30;
 * F-001 spec).
 *
 * Two implementations sit behind these types: a deterministic stub (default)
 * and a Supabase-backed adapter (selected only when VITE_SUPABASE_URL +
 * VITE_SUPABASE_ANON_KEY are present). For M1 only the auth/session methods
 * from F-002's spec and the account-management methods from F-003's spec are
 * declared; task and board methods land with M2+ features instead of being
 * speculated here.
 */

/** Roles per design doc §7.2. */
export type GroundworkRole = "property-manager" | "gardening-team" | "lawn-team";

/** The three §7.2 roles, canonical order (shared by every provider). */
export const GROUNDWORK_ROLES: readonly GroundworkRole[] = [
  "property-manager",
  "gardening-team",
  "lawn-team",
];

export interface GroundworkUser {
  email: string;
  displayName: string;
  role: GroundworkRole;
  enabled: boolean;
}

export interface GroundworkSession {
  user: GroundworkUser;
}

export type GroundworkSignInResult =
  | { ok: true; session: GroundworkSession }
  | {
      ok: false;
      reason: "unavailable" | "invalid-credentials" | "disabled";
      message: string;
    };

export interface GroundworkAuth {
  signIn(email: string, password: string): Promise<GroundworkSignInResult>;
  signOut(): Promise<void>;
  getSession(): Promise<GroundworkSession | null>;
  onAuthChange(
    listener: (session: GroundworkSession | null) => void,
  ): () => void;
}

/** Input for createAccount (F-003). */
export interface GroundworkNewAccount {
  email: string;
  password: string;
  displayName: string;
  role: GroundworkRole;
}

export type GroundworkCreateAccountResult =
  | { ok: true; account: GroundworkUser }
  | {
      ok: false;
      reason:
        | "unauthorized"
        | "duplicate-email"
        | "invalid-input"
        | "unavailable";
      message: string;
    };

export type GroundworkListAccountsResult =
  | { ok: true; accounts: GroundworkUser[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

export type GroundworkSetAccountEnabledResult =
  | { ok: true; account: GroundworkUser }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/**
 * Staff-account management (F-003, design doc §7.12). Every method is
 * property-manager only; any other caller (including signed-out) receives
 * reason "unauthorized". Accounts are identified by email — the natural key
 * (GroundworkUser has no separate id field). There is deliberately NO
 * deletion method: §7.17 is correct-forward, accounts are disabled only.
 */
export interface GroundworkAccounts {
  listAccounts(): Promise<GroundworkListAccountsResult>;
  createAccount(
    input: GroundworkNewAccount,
  ): Promise<GroundworkCreateAccountResult>;
  setAccountEnabled(
    id: string,
    enabled: boolean,
  ): Promise<GroundworkSetAccountEnabledResult>;
}

export interface GroundworkData {
  auth: GroundworkAuth;
  accounts: GroundworkAccounts;
}

/**
 * Provider-selection config, sourced from env in src/data/index.ts.
 */
export interface DataProviderConfig {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  /**
   * Isolated-data-dir hook from the M0 plan (Task 5 Step 1,
   * GROUNDWORK_DATA_URL). The stub ignores it; the backend-backed adapter
   * (F-002+) honors it. Reading it here keeps the app booting cleanly when
   * the E2E harness sets it.
   */
  backendUrl?: string;
}
