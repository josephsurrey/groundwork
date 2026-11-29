import type {
  GroundworkData,
  GroundworkRole,
  GroundworkSession,
  GroundworkSignInResult,
  GroundworkUser,
} from "./types";
import { GROUNDWORK_ROLES } from "./types";

/**
 * Namespaced localStorage key for the stub's persisted session (F-002 spec:
 * the session survives a page reload while signed in).
 */
export const STUB_SESSION_STORAGE_KEY = "groundwork.auth.session.v1";

/**
 * Namespaced localStorage key for the stub's persisted accounts (F-003:
 * PM-created staff accounts survive a page reload). Holds the full account
 * list (seeds + created, with stub-only plaintext dev passwords); empty or
 * absent falls back to the seed users.
 */
export const STUB_ACCOUNTS_STORAGE_KEY = "groundwork.auth.accounts.v1";

/**
 * Seeded fixture credentials for the stub provider (F-002 spec). These are
 * PUBLIC dev fixtures, not secrets: they exist so vitest and the E2E harness
 * exercise sign-in deterministically without a backend, and they are only
 * accepted by the stub — never by a live Supabase project.
 */
export const STUB_FIXTURE_PASSWORD = "groundwork-dev";

/** A seed user as stored internally: a GroundworkUser plus its fixture password. */
export interface StubSeedUser extends GroundworkUser {
  password: string;
}

/** Only three roles exist (§7.2); used for created-account validation. */
const ROLES: readonly GroundworkRole[] = GROUNDWORK_ROLES;

/** Email shape accepted by createAccount (both UI and provider validate). */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DEFAULT_SEED_USERS: StubSeedUser[] = [
  {
    email: "pm@groundwork.test",
    displayName: "Pat Manager",
    role: "property-manager",
    enabled: true,
    password: STUB_FIXTURE_PASSWORD,
  },
  {
    email: "gardener@groundwork.test",
    displayName: "Gina Gardener",
    role: "gardening-team",
    enabled: true,
    password: STUB_FIXTURE_PASSWORD,
  },
  {
    email: "lawn@groundwork.test",
    displayName: "Lars Lawn",
    role: "lawn-team",
    enabled: true,
    password: STUB_FIXTURE_PASSWORD,
  },
];

/** Minimal storage surface the stub needs (localStorage-shaped). */
export interface StubStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StubDataOptions {
  /** Defaults to window.localStorage when it exists; absent in plain node. */
  storage?: StubStorage;
  /** Defaults to the documented fixture users (F-002 spec). */
  seedUsers?: StubSeedUser[];
}

function defaultStorage(): StubStorage | undefined {
  return typeof localStorage === "undefined" ? undefined : localStorage;
}

/**
 * Stub provider: deterministic, no network (design doc §6). F-002 wires
 * sign-in against the seeded fixture users, persists the session in a
 * namespaced localStorage key, and notifies auth-change listeners on
 * sign-in/sign-out. F-003 adds PM-only account management: created staff
 * accounts persist alongside the seeds (STUB_ACCOUNTS_STORAGE_KEY) and a
 * disabled account cannot sign in. The isolated-data-dir hook
 * (DataProviderConfig.backendUrl) stays unused here by design.
 */
export function createStubData(options: StubDataOptions = {}): GroundworkData {
  const seedUsers = options.seedUsers ?? DEFAULT_SEED_USERS;
  const storage = options.storage ?? defaultStorage();
  const listeners = new Set<(session: GroundworkSession | null) => void>();
  /** In-memory accounts used only when no storage is available. */
  let memoryAccounts: StubSeedUser[] | null = null;
  /** In-memory session used only when no storage is available. */
  let memorySession: GroundworkSession | null = null;

  /**
   * Fresh copies of account records. The seed fixtures are module-level
   * objects: without copying, a disable that mutates a returned record is
   * reflected as applied even when the storage write fails, and leaks into
   * every later stub instance in the same JS context (seed-aliasing
   * regression, gv-tester 2026-11-30).
   */
  function copyAccounts(accounts: StubSeedUser[]): StubSeedUser[] {
    return accounts.map((account) => ({ ...account }));
  }

  /**
   * Reads the current account list. Persisted storage is authoritative once
   * written; until then (or when storage is unavailable/unreadable) the
   * configured seed users stand in. Re-read on every call so a second stub
   * instance over the same storage observes created accounts. Every return
   * is a fresh copy: callers must never hold or mutate the shared seed
   * fixtures or in-memory state, so a failed write leaves nothing behind.
   */
  function readAccounts(): StubSeedUser[] {
    if (!storage) return copyAccounts(memoryAccounts ?? seedUsers);
    let raw: string | null;
    try {
      raw = storage.getItem(STUB_ACCOUNTS_STORAGE_KEY);
    } catch {
      return copyAccounts(seedUsers);
    }
    if (raw === null) return copyAccounts(seedUsers);
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return copyAccounts(seedUsers);
      const accounts: StubSeedUser[] = [];
      for (const entry of parsed) {
        if (entry === null || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        if (typeof record.email !== "string") continue;
        accounts.push({
          email: record.email,
          displayName:
            typeof record.displayName === "string" && record.displayName.trim()
              ? record.displayName
              : record.email.split("@")[0],
          role: GROUNDWORK_ROLES.find((role) => role === record.role) ??
            "gardening-team",
          enabled: record.enabled !== false,
          password:
            typeof record.password === "string" ? record.password : "",
        });
      }
      return accounts.length > 0 ? accounts : copyAccounts(seedUsers);
    } catch {
      return copyAccounts(seedUsers);
    }
  }

  /** Persists the full account list; returns false when storage fails. */
  function writeAccounts(accounts: StubSeedUser[]): boolean {
    if (!storage) {
      memoryAccounts = accounts;
      return true;
    }
    try {
      storage.setItem(STUB_ACCOUNTS_STORAGE_KEY, JSON.stringify(accounts));
      return true;
    } catch {
      // Storage unavailable (quota, privacy mode): report the failure so a
      // create/disable is never silently lost.
      return false;
    }
  }

  function findAccount(email: string): StubSeedUser | undefined {
    const normalized = email.trim().toLowerCase();
    return readAccounts().find(
      (account) => account.email.toLowerCase() === normalized,
    );
  }

  /**
   * The signed-in caller's role, for PM-only authorization (F-003). With
   * storage, the persisted session is authoritative (a second instance that
   * disabled this account wins). Without storage, the in-memory session
   * stands in — a disabled account has no valid session either way.
   */
  function currentRole(): GroundworkRole | null {
    if (storage) return readPersistedSession()?.user.role ?? null;
    return memorySession?.user.role ?? null;
  }

  const NOT_MANAGER = {
    ok: false,
    reason: "unauthorized",
    message: "Only the property manager can manage staff accounts",
  } as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

  function toPublicUser(seed: StubSeedUser): GroundworkUser {
    return {
      email: seed.email,
      displayName: seed.displayName,
      role: seed.role,
      enabled: seed.enabled,
    };
  }

  /** Reads a persisted session, validating it against the current seed users. */
  function readPersistedSession(): GroundworkSession | null {
    if (!storage) return null;
    let raw: string | null;
    try {
      raw = storage.getItem(STUB_SESSION_STORAGE_KEY);
    } catch {
      return null;
    }
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as { user?: { email?: unknown } };
      const email =
        typeof parsed.user?.email === "string" ? parsed.user.email : null;
      if (email === null) return null;
      const account = findAccount(email);
      return account !== undefined && account.enabled
        ? { user: toPublicUser(account) }
        : null;
    } catch {
      return null;
    }
  }

  function persistSession(session: GroundworkSession | null): void {
    if (!storage) return;
    try {
      if (session === null) {
        storage.removeItem(STUB_SESSION_STORAGE_KEY);
      } else {
        storage.setItem(STUB_SESSION_STORAGE_KEY, JSON.stringify(session));
      }
    } catch {
      // Storage unavailable (quota, privacy mode): the session simply does
      // not survive a reload. Sign-in still succeeds for this page load.
    }
  }

  function notify(session: GroundworkSession | null): void {
    for (const listener of [...listeners]) listener(session);
  }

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
        memorySession = session;
        persistSession(session);
        notify(session);
        return { ok: true, session };
      },

      async signOut(): Promise<void> {
        memorySession = null;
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
