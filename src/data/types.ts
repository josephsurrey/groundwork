/**
 * Groundwork data seam — the single typed boundary for all app data and auth
 * access (decision recorded in the design doc Amendment record, 2026-11-30;
 * F-001 spec).
 *
 * Two implementations sit behind these types: a deterministic stub (default)
 * and a Supabase-backed adapter (selected only when VITE_SUPABASE_URL +
 * VITE_SUPABASE_ANON_KEY are present). M1 shipped the auth/session methods
 * (F-002) and the account-management methods (F-003); M2 adds task
 * capture/listing (F-007). Board methods land with M3+ features instead of
 * being speculated here.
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

/**
 * Phase 1 runs a single village with no tenant-switching UI (design doc
 * §7.15): both adapters stamp every task with this key. The schema and seam
 * carry the village key from day one; multi-village selection is a later
 * milestone's concern.
 */
export const DEFAULT_VILLAGE_KEY = "default";

/** Status transitions are M3 (F-007): only "new" exists until then. */
export type GroundworkTaskStatus = "new";

/** How a task's location was captured (F-007; §7.5 GPS/free-pin). */
export type GroundworkTaskLocationSource = "gps" | "manual" | "none";

export interface GroundworkTaskLocation {
  lat?: number;
  lon?: number;
  accuracyM?: number;
  note?: string;
  source: GroundworkTaskLocationSource;
}

/**
 * Optional resident-request fields (§7.7). Minimal-PII default: the
 * requester's name is optional and off by default in the UI (F-009's
 * concern, not the seam's).
 */
export interface GroundworkTaskResident {
  unit?: string;
  luminRef?: string;
  requesterName?: string;
}

/** A captured task (F-007). photoRefs are provider-shaped strings: in-memory
 * data URLs on the stub, storage paths on Supabase. */
export interface GroundworkTask {
  id: string;
  villageKey: string;
  description: string;
  photoRefs: string[];
  location: GroundworkTaskLocation;
  status: GroundworkTaskStatus;
  resident?: GroundworkTaskResident;
  /** Email of the signed-in user who captured the task (the identity key). */
  createdBy: string;
  /** ISO timestamp of capture. */
  createdAt: string;
}

/**
 * Photo bytes handed to the seam at capture (F-007). Compression is F-009's
 * job; whether photos are required at the UI is decided there too — the seam
 * permits photo-less tasks so F-008's text-only capture path works.
 */
export interface GroundworkNewTaskPhoto {
  bytes: Uint8Array;
  filename: string;
  mime: string;
}

/** Input for createTask (F-007). Location/resident are optional; a task with
 * neither is a plain text capture. */
export interface GroundworkNewTask {
  description: string;
  photos?: GroundworkNewTaskPhoto[];
  location?: GroundworkTaskLocation;
  resident?: GroundworkTaskResident;
}

export type GroundworkCreateTaskResult =
  | { ok: true; task: GroundworkTask }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkListRecentTasksResult =
  | { ok: true; tasks: GroundworkTask[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/**
 * Task capture and listing (F-007, design doc §7.5/§7.7). Any signed-in
 * member of the village may create and read tasks; signed-out callers
 * receive reason "unauthorized". There is deliberately NO deletion method:
 * §7.17 is correct-forward — tasks are corrected with follow-up edits,
 * never removed (mirrors GroundworkAccounts above). Status transitions
 * arrive with M3; nothing in M2 mutates the status field.
 */
export interface GroundworkTasks {
  createTask(input: GroundworkNewTask): Promise<GroundworkCreateTaskResult>;
  /** Newest-first, bounded by limit, scoped to the session's village. */
  listRecentTasks(limit: number): Promise<GroundworkListRecentTasksResult>;
}

export interface GroundworkData {
  auth: GroundworkAuth;
  accounts: GroundworkAccounts;
  tasks: GroundworkTasks;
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
