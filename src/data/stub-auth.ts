import { GROUNDWORK_ROLES } from "./types";
import type {
  GroundworkAccounts,
  GroundworkAuth,
  GroundworkRole,
  GroundworkSession,
  GroundworkSignInResult,
  GroundworkUser,
} from "./types";

/** A seed user as stored internally: a GroundworkUser plus its fixture password. */
export interface StubSeedUser extends GroundworkUser {
  password: string;
}

/** Only three roles exist (§7.2); used for created-account validation. */
const ROLES: readonly GroundworkRole[] = GROUNDWORK_ROLES;

/** Email shape accepted by createAccount (both UI and provider validate). */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The client/auth seam's dependencies (F-002, F-003): the session/account
 * persistence plumbing the auth and accounts methods call through — the
 * composition root owns the storage-backed implementations.
 */
export interface StubAuthDeps {
  /** The signed-in caller's role, for PM-only account gating (F-003). */
  currentRole(): GroundworkRole | null;
  /** Account persistence shared with the composition root (F-003). */
  readAccounts(): StubSeedUser[];
  writeAccounts(accounts: StubSeedUser[]): boolean;
  findAccount(email: string): StubSeedUser | undefined;
  /** Session persistence shared with the composition root (F-002). */
  readPersistedSession(): GroundworkSession | null;
  persistSession(session: GroundworkSession | null): void;
  /** The in-memory session (no-storage mode) signIn/signOut maintain. */
  setMemorySession(session: GroundworkSession | null): void;
  /** The auth-change listener registry (F-002). */
  listeners: Set<(session: GroundworkSession | null) => void>;
  /** Notifies every registered listener on sign-in/sign-out (F-002). */
  notify(session: GroundworkSession | null): void;
  /** Strips the fixture password from a stored record (F-002). */
  toPublicUser(seed: StubSeedUser): GroundworkUser;
}

/** The accounts adapter and the auth methods (F-002/F-003). */
export interface StubAuthSlice {
  auth: GroundworkAuth;
  accounts: GroundworkAccounts;
}

const NOT_MANAGER = {
  ok: false,
  reason: "unauthorized",
  message: "Only the property manager can manage staff accounts",
} as const;

const invalid = (message: string) =>
  ({ ok: false, reason: "invalid-input", message }) as const;

/**
 * §7.11/§7.12 auth + accounts on the stub provider (F-002 sign-in against
 * the seeded fixture users, F-003 PM-only staff management), split from
 * stub.ts along the identity/auth seam (F-059) — the same slice shape
 * supabase-auth.ts uses.
 */
export function createStubAuth(deps: StubAuthDeps): StubAuthSlice {
  const {
    currentRole,
    readAccounts,
    writeAccounts,
    findAccount,
    readPersistedSession,
    persistSession,
    setMemorySession,
    listeners,
    notify,
    toPublicUser,
  } = deps;

  return {
    auth: {
      async signIn(email, password): Promise<GroundworkSignInResult> {
        const account = findAccount(email);
        if (account === undefined || account.password !== password) {
          return {
            ok: false,
            reason: "invalid-credentials",
            message: "Invalid email or password",
          };
        }
        if (!account.enabled) {
          return {
            ok: false,
            reason: "disabled",
            message: "This account has been disabled",
          };
        }
        const session: GroundworkSession = { user: toPublicUser(account) };
        setMemorySession(session);
        persistSession(session);
        notify(session);
        return { ok: true, session };
      },

      async signOut(): Promise<void> {
        setMemorySession(null);
        persistSession(null);
        notify(null);
      },

      // Re-read on every call so a second stub instance over the same
      // storage (simulated reload, second tab) observes the session.
      async getSession(): Promise<GroundworkSession | null> {
        return readPersistedSession();
      },

      onAuthChange(listener): () => void {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },

    accounts: {
      async listAccounts() {
        if (currentRole() !== "property-manager") return NOT_MANAGER;
        const accounts = readAccounts()
          .map(toPublicUser)
          .sort((a, b) => a.email.localeCompare(b.email));
        return { ok: true, accounts };
      },

      async createAccount(input) {
        if (currentRole() !== "property-manager") return NOT_MANAGER;
        const email = input.email.trim().toLowerCase();
        if (!EMAIL_PATTERN.test(email)) {
          return invalid("Enter a valid email address");
        }
        const displayName = input.displayName.trim();
        if (displayName.length === 0) {
          return invalid("Enter a display name");
        }
        if (!ROLES.includes(input.role)) {
          return invalid("Choose a role");
        }
        if (input.password.length < 8) {
          return invalid("Password must be at least 8 characters");
        }
        const accounts = readAccounts();
        if (
          accounts.some((account) => account.email.toLowerCase() === email)
        ) {
          return {
            ok: false,
            reason: "duplicate-email",
            message: "An account with this email already exists",
          };
        }
        const account: StubSeedUser = {
          email,
          displayName,
          role: input.role,
          enabled: true,
          password: input.password,
        };
        if (!writeAccounts([...accounts, account])) {
          return { ok: false, reason: "unavailable", message: "Could not save the account" };
        }
        return { ok: true, account: toPublicUser(account) };
      },

      async setAccountEnabled(id, enabled) {
        if (currentRole() !== "property-manager") return NOT_MANAGER;
        const normalized = id.trim().toLowerCase();
        const accounts = readAccounts();
        const account = accounts.find(
          (candidate) => candidate.email.toLowerCase() === normalized,
        );
        if (account === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: "No account found for this email",
          };
        }
        account.enabled = enabled;
        if (!writeAccounts(accounts)) {
          return { ok: false, reason: "unavailable", message: "Could not save the account" };
        }
        return { ok: true, account: toPublicUser(account) };
      },
    },
  };
}
