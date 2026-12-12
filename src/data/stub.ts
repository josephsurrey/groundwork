import { createDefaultConnectivity, createInMemoryOfflineStore, createOutboxQueue } from "./offline";
import { normalizeIdentity } from "./task-validation";
import { createSimulatedSyncBackend } from "./sim-backend";
import type { SyncBackend } from "./sync";
import { createSyncEngine } from "./sync";
import { createStubAuth } from "./stub-auth";
import type { StubSeedUser } from "./stub-auth";
import { createStubOverlays } from "./stub-overlays";
import {
  createRecordingPushSender,
  sendNotificationEvent,
} from "../notify/notify-assignment";
import type { NotifyPushDeps, NotifyPushReport } from "../notify/notify-assignment";
import type { GroundworkDigestReport } from "../data/notification-types";
import { runDailyDigest } from "../notify/daily-digest";
import { createRecordingEmailSender } from "../notify/email-sender";
import {
  createStubNotifications,
  createStubNotificationsState,
} from "./stub-notifications";
import { createStubProposals } from "./stub-proposals";
import { createStubSchedules } from "./stub-schedules";
import { createStubTasks } from "./stub-tasks";
import { createStubZones } from "./stub-zones";
import type {
  GroundworkConnectivity,
  GroundworkData,
  GroundworkNotifications,
  GroundworkRole,
  GroundworkSendTestDigestResult,
  GroundworkSession,
  GroundworkTask,
  GroundworkTasks,
  GroundworkUser,
  OfflineStore,
} from "./types";
import { GROUNDWORK_ROLES } from "./types";

/**
 * F-059 seam split (PROP-39): the stub provider's modules under src/data/ —
 * identity/auth + accounts (stub-auth.ts), the task read model + capture and
 * lifecycle methods + the offline persist/enqueue plumbing (stub-tasks.ts),
 * zones (stub-zones.ts, F-045), map overlays (stub-overlays.ts, F-047), and
 * this composition root with the session/account persistence machinery. The
 * re-exports below keep the historical "./stub" import paths (colocated
 * suites, AccountsScreen, src/data/index.ts) working unchanged.
 */
export type { StubSeedUser } from "./stub-auth";
export { EMAIL_PATTERN } from "./stub-auth";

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
  /**
   * ISO timestamps for captured tasks (F-007); defaults to the current
   * time. Injectable so ordering tests stay deterministic.
   */
  now?: () => string;
  /**
   * M4 (F-033): the durable offline store behind the outbox and the local
   * read model. Defaults to a per-instance in-memory store — the stub's
   * tasks stay reload-volatile (documented since F-007, and the E2E
   * scenarios rely on a fresh stub per load); durability is exercised by
   * injecting a store shared across instances (the offline-outbox suites).
   */
  offlineStore?: OfflineStore;
  /**
   * M4 (F-033): injectable connectivity; defaults to navigator.onLine plus
   * the online/offline events (always online outside a browser). The stub
   * has no network, so connectivity changes nothing about the TASK writes —
   * they apply locally and enqueue either way. It does gate the
   * online-managed surfaces: schedule CRUD/generation (F-062) refuse
   * offline with `unavailable` exactly as the Supabase adapter does.
   */
  connectivity?: GroundworkConnectivity;
  /**
   * M4 (F-035): the sync backend behind the flush — the simulated server
   * the outbox replays to. Defaults to a per-instance simulated store;
   * tests (and the E2E suite, in stub mode) inject one to observe what the
   * flush actually wrote.
   */
  syncBackend?: SyncBackend;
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
 * disabled account cannot sign in. F-007 adds task capture/listing: tasks
 * are in-memory only (they do not survive a reload) and start empty — no
 * seeds. The isolated-data-dir hook (DataProviderConfig.backendUrl) stays
 * unused here by design.
 */
/**
 * F-076: a successful assignment fires the notify-assignment core with the
 * assignee as the single recipient (deliverable 3's "on task assignment");
 * every other lifecycle method passes through untouched.
 */
function withAssignmentPush(
  tasks: GroundworkTasks,
  notifyAssignment: (task: GroundworkTask, assignee: string) => void,
): GroundworkTasks {
  return {
    ...tasks,
    async assignTask(id, userId) {
      const result = await tasks.assignTask(id, userId);
      if (result.ok) {
        notifyAssignment(result.task, result.task.ownerId ?? userId);
      }
      return result;
    },
  };
}

/**
 * F-077: the PM-only "send test digest" action rides the notifications
 * slice with the SAME shape the Supabase adapter returns — the in-memory
 * slice implements the owner-only rows, the digest run needs the task read
 * and the caller's role, so the composition root layers it on (the
 * withAssignmentPush pattern; no side door into the seam).
 */
function withTestDigest(
  notifications: Omit<GroundworkNotifications, "sendTestDigest">,
  sendTestDigest: () => Promise<GroundworkSendTestDigestResult>,
): GroundworkNotifications {
  return { ...notifications, sendTestDigest };
}

export function createStubData(options: StubDataOptions = {}): GroundworkData {
  const seedUsers = options.seedUsers ?? DEFAULT_SEED_USERS;
  const storage = options.storage ?? defaultStorage();
  const now = options.now ?? (() => new Date().toISOString());
  const listeners = new Set<(session: GroundworkSession | null) => void>();
  /** In-memory accounts used only when no storage is available. */
  let memoryAccounts: StubSeedUser[] | null = null;
  /** In-memory session used only when no storage is available. */
  let memorySession: GroundworkSession | null = null;

  /**
   * M4 offline machinery (F-033, §7.9): the durable outbox + local read
   * model. The tasks read model lives in stub-tasks.ts; when a durable
   * store is present every mutation writes through to it and boot loads it
   * back (simulated reload = a second instance over the same store).
   * Outbox records carry the client-minted task/event ids so replay
   * (F-035) is idempotent.
   */
  const offlineStore = options.offlineStore ?? createInMemoryOfflineStore();
  const connectivity = options.connectivity ?? createDefaultConnectivity();
  const outbox = createOutboxQueue(offlineStore, { now });

  /**
   * M4 sync engine (F-035, §7.9): replays the outbox to the simulated
   * backend when connectivity returns, on app focus, and through the
   * manual retry hook (offline.flush below). The stub always applies
   * locally first, so no local re-apply is needed on success.
   */
  const syncBackend = options.syncBackend ?? createSimulatedSyncBackend();
  const sync = createSyncEngine(offlineStore, outbox, syncBackend, connectivity, { now });
  sync.start();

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
    return currentUser()?.role ?? null;
  }

  /**
   * The signed-in caller's user, for task attribution (F-007: createdBy is
   * the session user's email — the same identity key accounts use).
   */
  function currentUser(): GroundworkUser | null {
    if (storage) return readPersistedSession()?.user ?? null;
    return memorySession?.user ?? null;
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

  // F-076 (deliverable 3, stub side): the send-path deps — the SAME
  // in-memory notification state the owner-only seam manages (the service
  // role's RLS bypass, mirrored in memory) and the RECORDING sender double:
  // dev/E2E never sends real push (spec deliverable 4).
  const notificationsState = createStubNotificationsState();
  const recordingSender = createRecordingPushSender(now);
  // F-077 (deliverable 2, stub side): the digest path's RECORDING email
  // double — dev/E2E never sends real email; every send is assertable as
  // text through the diagnostics hook below and the settings screen's
  // rendered outcome.
  const digestSender = createRecordingEmailSender(now);
  const digestReports: GroundworkDigestReport[] = [];
  const pushDeps: NotifyPushDeps = {
    vapidConfigured: () => true,
    getPreferences: async (userId) =>
      notificationsState.preferences.get(userId) ?? null,
    listSubscriptions: async (userId) =>
      notificationsState.subscriptions
        .filter((subscription) => subscription.userId === userId)
        .map((subscription) => ({ ...subscription })),
    deleteSubscription: async (subscriptionId) => {
      const index = notificationsState.subscriptions.findIndex(
        (subscription) => subscription.id === subscriptionId,
      );
      if (index !== -1) notificationsState.subscriptions.splice(index, 1);
    },
    sender: recordingSender,
  };
  // Dev diagnostics surface (AC 4): the harness hook exposes the recorded
  // sends as structured text. Guarded — stub.ts is imported under node too.
  // F-076 rework (PM note b): the fire-and-forget's NotifyPushReport used to
  // be discarded, so skips/prunes/errors were invisible to dev/E2E; the
  // reports land in a sibling hook. Callers receive copies, never the buffer.
  const pushReports: NotifyPushReport[] = [];
  if (typeof window !== "undefined") {
    (window as unknown as Record<string, unknown>).__GW_PUSH_SENDS__ = () =>
      recordingSender.sends();
    (window as unknown as Record<string, unknown>).__GW_PUSH_REPORTS__ = () =>
      pushReports.map((report) => ({
        ...report,
        skipped: report.skipped.map((skip) => ({ ...skip })),
        pruned: [...report.pruned],
        errors: [...report.errors],
      }));
    // F-077: the recorded digest email sends, copy-out like the push hooks.
    (window as unknown as Record<string, unknown>).__GW_DIGEST_SENDS__ = () =>
      digestSender.sends();
  }
  const tasks = withAssignmentPush(
    createStubTasks({ currentUser, now, offlineStore, outbox }),
    (task, assignee) => {
      // Fire-and-forget: the notification is best-effort by design (§3
      // line 82) — sendNotificationEvent never throws, and the assignment
      // result returns without waiting on it. The resolved report (sent/
      // skipped/pruned/errors) lands in the diagnostics buffer above instead
      // of being discarded.
      void sendNotificationEvent(
        {
          kind: "assigned",
          taskId: task.id,
          taskDescription: task.description,
          recipients: [assignee],
        },
        pushDeps,
      ).then((report) => {
        pushReports.push(report);
      });
    },
  );

  // F-077 (deliverable 3, stub side): the PM-only test digest runs the SAME
  // core the scheduled function runs — restricted to the caller, reading the
  // caller's stored preference (absent row = the false default) and the full
  // in-memory task read (done included, so the core's done-exclusion is
  // exercised end-to-end). The recording email double IS the provider in
  // dev/E2E: sends record, nothing leaves the machine.
  async function sendTestDigest(): Promise<GroundworkSendTestDigestResult> {
    const user = currentUser();
    if (user === null) {
      return {
        ok: false,
        reason: "unauthorized",
        message: "Sign in to send a test digest",
      };
    }
    if (!connectivity.online) {
      return {
        ok: false,
        reason: "unavailable",
        message:
          "Notifications are managed online; reconnect to send a test digest",
      };
    }
    if (user.role !== "property-manager") {
      return {
        ok: false,
        reason: "unauthorized",
        message: "Only the property manager can send a test digest",
      };
    }
    const userId = normalizeIdentity(user.email);
    const report = await runDailyDigest({
      now,
      listDigestCandidates: async () => {
        const row = notificationsState.preferences.get(userId);
        return [
          {
            email: userId,
            role: user.role,
            digestEnabled: row?.digestEnabled === true,
          },
        ];
      },
      listTasks: async () => {
        const queues = await tasks.listQueues({ includeDone: true });
        if (!queues.ok) throw new Error(queues.message);
        return queues.tasks.map((task) => ({
          description: task.description,
          status: task.status,
          scheduledFor: task.scheduledFor,
          residentName: task.resident?.requesterName,
        }));
      },
      emailConfigured: () => true,
      sender: digestSender,
    });
    digestReports.push(report);
    return { ok: true, report };
  }

  // Hoisted so the proposals slice below can apply through the SAME
  // schedule seam methods (F-064 — no side door).
  const schedules = createStubSchedules({
    currentUser,
    now,
    connectivity,
    createTask: (input) => tasks.createTask(input),
  });

  return {
    ...createStubAuth({
      currentRole,
      readAccounts,
      writeAccounts,
      findAccount,
      readPersistedSession,
      persistSession,
      setMemorySession: (session) => {
        memorySession = session;
      },
      listeners,
      notify,
      toPublicUser,
    }),

    zones: createStubZones({ currentUser, now }),

    overlays: createStubOverlays({ currentUser, now, storage }),

    tasks,

    /**
     * M6 (F-062, §8): schedules stay online-managed (the zones precedent) —
     * the injectable connectivity gates them; generated tasks materialize
     * through the same createTask the capture path uses.
     */
    schedules,

    /**
     * M6 (F-064, §8): member proposals + PM decisions — online-managed
     * like schedules; approval applies through the schedules slice above
     * (the SAME F-062 seam methods, no side door).
     */
    proposals: createStubProposals({
      currentUser,
      now,
      connectivity,
      schedules,
    }),

    /**
     * M7 (F-074, §7.10): per-user notification preferences + web-push
     * subscriptions — owner-only rows (migration 0009's RLS), online-managed
     * like schedules/proposals; the injectable connectivity gates them.
     */
    notifications: withTestDigest(
      createStubNotifications({
        currentUser,
        now,
        connectivity,
        state: notificationsState,
      }),
      sendTestDigest,
    ),

    /**
     * M4 (F-033/F-035, §7.9): connectivity state + the durable outbox view
     * + the sync engine's flush (the manual retry hook; the auto triggers —
     * connectivity return, app focus — are wired at creation above).
     */
    offline: {
      connectivity,
      listRecords: () => outbox.list(),
      flush: (options) => sync.flush(options),
    },
  };
}
