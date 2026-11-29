import type {
  GroundworkData,
  GroundworkSession,
  GroundworkSignInResult,
  GroundworkUser,
} from "./types";

/**
 * Namespaced localStorage key for the stub's persisted session (F-002 spec:
 * the session survives a page reload while signed in).
 */
export const STUB_SESSION_STORAGE_KEY = "groundwork.auth.session.v1";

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
 * sign-in/sign-out. The isolated-data-dir hook (DataProviderConfig.backendUrl)
 * stays unused here by design.
 */
export function createStubData(options: StubDataOptions = {}): GroundworkData {
  const seedUsers = options.seedUsers ?? DEFAULT_SEED_USERS;
  const storage = options.storage ?? defaultStorage();
  const listeners = new Set<(session: GroundworkSession | null) => void>();

  function findSeedUser(email: string): StubSeedUser | undefined {
    const normalized = email.trim().toLowerCase();
    return seedUsers.find((user) => user.email.toLowerCase() === normalized);
  }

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
      const seed = findSeedUser(email);
      return seed !== undefined && seed.enabled
        ? { user: toPublicUser(seed) }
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
        const seed = findSeedUser(email);
        if (seed === undefined || seed.password !== password) {
          return {
            ok: false,
            reason: "invalid-credentials",
            message: "Invalid email or password",
          };
        }
        if (!seed.enabled) {
          return {
            ok: false,
            reason: "disabled",
            message: "This account has been disabled",
          };
        }
        const session: GroundworkSession = { user: toPublicUser(seed) };
        persistSession(session);
        notify(session);
        return { ok: true, session };
      },

      async signOut(): Promise<void> {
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
  };
}
