/* eslint-disable max-lines -- F-041 (PROP-23, 2026-12-03): the stub provider
 * (941 lines) stays over the line budget pending its own split (F-041 out of
 * scope: "Splitting src/data/stub.ts"); the max-lines guard lands here so
 * the budget holds for everything else. */
import type {
  GroundworkCompleteTaskInput,
  GroundworkConnectivity,
  GroundworkData,
  GroundworkListQueuesResult,
  GroundworkListTaskEventsResult,
  GroundworkNewTaskPhoto,
  GroundworkOutboxBlobRef,
  GroundworkRole,
  GroundworkSession,
  GroundworkSignInResult,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskQueueFilter,
  GroundworkTaskTransitionResult,
  GroundworkUser,
  OfflineStore,
} from "./types";
import { DEFAULT_VILLAGE_KEY, GROUNDWORK_ROLES } from "./types";
import {
  createDefaultConnectivity,
  createInMemoryOfflineStore,
  createOutboxQueue,
  mintClientId,
} from "./offline";
import { createSimulatedSyncBackend } from "./sim-backend";
import type { SyncBackend } from "./sync";
import { createSyncEngine } from "./sync";
import { createStubZones } from "./stub-zones";
import { createStubOverlays } from "./stub-overlays";
import {
  TASK_LIFECYCLE_MESSAGES,
  TASK_OWNER_PERMISSION_MESSAGES,
  normalizeIdentity,
  taskTransitionRefusal,
  validateCompleteTask,
  validateNewTask,
  validateTaskTags,
  validateTaskZoneId,
} from "./task-validation";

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
   * has no network, so connectivity changes nothing about its writes — they
   * apply locally and enqueue either way.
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
   * In-memory tasks (F-007), newest capture tracked by a per-instance
   * sequence so same-timestamp creations still order deterministically.
   */
  const tasks: Array<{ seq: number; task: GroundworkTask }> = [];
  let taskSequence = 0;
  /**
   * Append-only event history (F-021, §7.4/§7.17), ordered by insertion
   * (oldest → newest); a per-instance sequence keeps ids and same-timestamp
   * appends deterministic.
   */
  const taskEvents: GroundworkTaskEvent[] = [];
  let eventSequence = 0;

  /**
   * M4 offline machinery (F-033, §7.9): the durable outbox + local read
   * model. The in-memory arrays above ARE the local read model; when a
   * durable store is present every mutation writes through to it and boot
   * loads it back (simulated reload = a second instance over the same
   * store). Outbox records carry the client-minted task/event ids so replay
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
   * Loads the durable read model once (when present) and continues the
   * per-instance id sequences past the loaded records, so a second instance
   * over the same store never mints a colliding `task-NNNN`/`event-NNNN`.
   * The continuation also passes the loaded STORE seqs (F-033 tester probe:
   * with the in-memory store's shared seq counter, photo-captures interleave
   * event/outbox puts, so a loaded task's store seq can exceed the id
   * counter) — new tasks then push at a seq above every loaded record and
   * the same-createdAt tie-break (`b.seq - a.seq`) stays newest-first.
   */
  let modelLoaded: Promise<void> | null = null;
  function ensureModelLoaded(): Promise<void> {
    if (modelLoaded === null) {
      modelLoaded = (async () => {
        const [storedTasks, storedEvents] = await Promise.all([
          offlineStore.listTasks(),
          offlineStore.listTaskEvents(),
        ]);
        for (const record of storedTasks) {
          tasks.push({ seq: record.seq, task: record.task });
          taskSequence = Math.max(taskSequence, record.seq);
          const seeded = /^task-(\d+)$/.exec(record.task.id);
          if (seeded !== null) {
            taskSequence = Math.max(taskSequence, Number(seeded[1]));
          }
        }
        for (const record of storedEvents) {
          taskEvents.push(record.event);
          eventSequence = Math.max(eventSequence, record.seq);
          const seeded = /^event-(\d+)$/.exec(record.event.id);
          if (seeded !== null) {
            eventSequence = Math.max(eventSequence, Number(seeded[1]));
          }
        }
      })();
    }
    return modelLoaded;
  }

  /** Persists the local read model after a mutation (durable mode). */
  function persistLocally(
    task: GroundworkTask,
    events: GroundworkTaskEvent[],
  ): Promise<unknown> {
    return Promise.all([
      offlineStore.putTask(task),
      ...events.map((event) => offlineStore.putTaskEvent(event)),
    ]);
  }

  /**
   * Queues one capture: the photo bytes land in the durable blob store and
   * the create-task record carries them by ref with size/mime metadata
   * (blobRefs) alongside the full client-built task + created event.
   */
  async function enqueueCapture(
    task: GroundworkTask,
    createdEvent: GroundworkTaskEvent,
    photos: GroundworkNewTaskPhoto[],
  ): Promise<void> {
    const blobRefs: GroundworkOutboxBlobRef[] = [];
    for (const photo of photos) {
      blobRefs.push(
        await offlineStore.putBlob(mintClientId("photo"), photo.bytes, {
          filename: photo.filename,
          mime: photo.mime,
        }),
      );
    }
    await outbox.enqueue({
      kind: "create-task",
      payload: { task: copyTask(task), createdEvent: copyEvent(createdEvent) },
      ...(blobRefs.length > 0 ? { blobRefs } : {}),
    });
  }

  /** Queues one lifecycle transition (event + the task state after it);
   * completion photos ride as blobRefs on the record. */
  async function enqueueTransition(
    event: GroundworkTaskEvent,
    taskAfter: GroundworkTask,
    photos: GroundworkNewTaskPhoto[] = [],
  ): Promise<void> {
    const blobRefs: GroundworkOutboxBlobRef[] = [];
    for (const photo of photos) {
      blobRefs.push(
        await offlineStore.putBlob(mintClientId("photo"), photo.bytes, {
          filename: photo.filename,
          mime: photo.mime,
        }),
      );
    }
    await outbox.enqueue({
      kind: "lifecycle-event",
      payload: { event: copyEvent(event), taskAfter: copyTask(taskAfter) },
      ...(blobRefs.length > 0 ? { blobRefs } : {}),
    });
  }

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

  const NOT_MANAGER = {
    ok: false,
    reason: "unauthorized",
    message: "Only the property manager can manage staff accounts",
  } as const;

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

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

  /**
   * Encodes photo bytes as an in-memory data-URL ref (F-007): the stub has
   * no storage bucket, so refs stay valid for the page's lifetime only.
   */
  function photoRef(photo: GroundworkNewTaskPhoto): string {
    let binary = "";
    const chunkSize = 0x8000;
    for (let offset = 0; offset < photo.bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(
        ...photo.bytes.subarray(offset, offset + chunkSize),
      );
    }
    return `data:${photo.mime};base64,${btoa(binary)}`;
  }

  /**
   * Fresh copies of task records: callers must never hold or mutate the
   * shared in-memory state (same rationale as copyAccounts above).
   */
  function copyTask(task: GroundworkTask): GroundworkTask {
    return {
      ...task,
      photoRefs: [...task.photoRefs],
      location: { ...task.location },
      resident: task.resident === undefined ? undefined : { ...task.resident },
      team: task.team,
      specialtyTags:
        task.specialtyTags === undefined ? undefined : [...task.specialtyTags],
      ownerId: task.ownerId,
    };
  }

  /**
   * Fresh copies of event records (F-021): the append-only history is
   * read-only for callers, so returned events (and payload arrays) are
   * copies too.
   */
  function copyEvent(event: GroundworkTaskEvent): GroundworkTaskEvent {
    const payload: GroundworkTaskEventPayload = { ...event.payload };
    if (payload.photoRefs !== undefined) {
      payload.photoRefs = [...payload.photoRefs];
    }
    if (payload.specialtyTags !== undefined) {
      payload.specialtyTags = [...payload.specialtyTags];
    }
    return { ...event, payload };
  }

  /** Appends one lifecycle event; the only writer of taskEvents (§7.17). */
  function appendEvent(
    event: Omit<GroundworkTaskEvent, "id" | "at">,
  ): GroundworkTaskEvent {
    eventSequence += 1;
    const record: GroundworkTaskEvent = {
      ...event,
      id: `event-${String(eventSequence).padStart(4, "0")}`,
      at: now(),
    };
    taskEvents.push(record);
    return record;
  }

  /** Village-scoped task lookup by id (§7.15). */
  function findTask(
    id: string,
  ): { seq: number; task: GroundworkTask } | undefined {
    const normalized = id.trim();
    return tasks.find(
      (record) =>
        record.task.id === normalized &&
        record.task.villageKey === DEFAULT_VILLAGE_KEY,
    );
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

    zones: createStubZones({ currentUser, now }),

    overlays: createStubOverlays({ currentUser, now, storage }),

    tasks: {
      async createTask(input) {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to capture tasks");
        const validated = validateNewTask(input);
        if (!validated.ok) {
          return {
            ok: false,
            reason: "invalid-input",
            message: validated.message,
          };
        }
        taskSequence += 1;
        const task: GroundworkTask = {
          id: `task-${String(taskSequence).padStart(4, "0")}`,
          villageKey: DEFAULT_VILLAGE_KEY,
          description: validated.value.description,
          photoRefs: validated.value.photos.map(photoRef),
          location: validated.value.location,
          status: "new",
          resident: validated.value.resident,
          // F-048: the capture's optional zone/villa reference rides the
          // task (shape-validated; existence is the server FK's job).
          zoneId: validated.value.zoneId,
          createdBy: normalizeIdentity(user.email),
          createdAt: now(),
        };
        tasks.push({ seq: taskSequence, task });
        // §7.4: creation is recorded like every later transition (F-021).
        // A capture with a zone records the initial reference in the
        // created event's payload (F-048) — history's zone baseline.
        const createdPayload: GroundworkTaskEventPayload = {
          description: task.description,
        };
        if (task.zoneId !== undefined) createdPayload.zoneId = task.zoneId;
        const createdEvent = appendEvent({
          taskId: task.id,
          type: "created",
          actorId: normalizeIdentity(user.email),
          payload: createdPayload,
        });
        // §7.9 (F-033): the capture applies locally and queues durably —
        // the task is visible in the read model right away, and the record
        // stays pending until F-035's flush syncs it.
        await persistLocally(task, [createdEvent]);
        await enqueueCapture(task, createdEvent, validated.value.photos);
        return { ok: true, task: copyTask(task) };
      },

      async listRecentTasks(limit) {
        await ensureModelLoaded();
        if (currentUser() === null) return signedOut("Sign in to see recent tasks");
        const bounded = Number.isFinite(limit)
          ? Math.max(0, Math.floor(limit))
          : 0;
        const recent = tasks
          .filter((record) => record.task.villageKey === DEFAULT_VILLAGE_KEY)
          .sort((a, b) =>
            a.task.createdAt === b.task.createdAt
              ? b.seq - a.seq
              : b.task.createdAt.localeCompare(a.task.createdAt),
          )
          .slice(0, bounded)
          .map((record) => copyTask(record.task));
        return { ok: true, tasks: recent };
      },

      /**
       * §7.3 queues (F-021): oldest-unfinished-first (D4), done excluded by
       * default, filtered client-side by team (incl. untagged, D4) and
       * optional specialty tag — one village's tasks are small enough to
       * filter in memory (§7.15 phase 1).
       */
      async listQueues(
        filter: GroundworkTaskQueueFilter = {},
      ): Promise<GroundworkListQueuesResult> {
        await ensureModelLoaded();
        if (currentUser() === null) return signedOut("Sign in to see the queues");
        const includeDone = filter.includeDone === true;
        const queues = tasks
          .filter((record) => record.task.villageKey === DEFAULT_VILLAGE_KEY)
          .filter((record) => includeDone || record.task.status !== "done")
          .filter((record) => {
            if (filter.team === undefined) return true;
            if (filter.team === "untagged") return record.task.team === undefined;
            return record.task.team === filter.team;
          })
          .filter((record) =>
            filter.specialtyTag === undefined
              ? true
              : (record.task.specialtyTags ?? []).includes(filter.specialtyTag),
          )
          .sort((a, b) =>
            a.task.createdAt === b.task.createdAt
              ? a.seq - b.seq
              : a.task.createdAt.localeCompare(b.task.createdAt),
          )
          .map((record) => copyTask(record.task));
        return { ok: true, tasks: queues };
      },

      /** §7.3 claim: any signed-in staff, only from "new" (F-021). */
      async claimTask(id): Promise<GroundworkTaskTransitionResult> {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to claim tasks");
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        if (record.task.status !== "new") {
          return invalid(
            taskTransitionRefusal("claim", record.task.status),
          );
        }
        // F-025: the session identity is stored canonical (trim + lowercase),
        // matching the account email on the data seam.
        const ownerId = normalizeIdentity(user.email);
        record.task.status = "assigned";
        record.task.ownerId = ownerId;
        const claimedEvent = appendEvent({
          taskId: record.task.id,
          type: "claimed",
          actorId: ownerId,
          payload: { ownerId },
        });
        // §7.9 (F-033): the transition applies locally and queues durably.
        await persistLocally(record.task, [claimedEvent]);
        await enqueueTransition(claimedEvent, record.task);
        return { ok: true, task: copyTask(record.task) };
      },

      /** §7.3 assign: PM-only, from "new" or a re-assign (F-021). */
      async assignTask(id, userId): Promise<GroundworkTaskTransitionResult> {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to assign tasks");
        if (user.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_LIFECYCLE_MESSAGES.assignPermission,
          };
        }
        // F-025: the assignee input is stored canonical (trim + lowercase) —
        // a mixed-case naming converges to the account email.
        const assignee = typeof userId === "string" ? normalizeIdentity(userId) : "";
        if (assignee.length === 0) {
          return invalid(TASK_LIFECYCLE_MESSAGES.assignNeedsPerson);
        }
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        if (record.task.status === "done") {
          return invalid(taskTransitionRefusal("assign", record.task.status));
        }
        record.task.status = "assigned";
        record.task.ownerId = assignee;
        const assignedEvent = appendEvent({
          taskId: record.task.id,
          type: "assigned",
          actorId: normalizeIdentity(user.email),
          payload: { ownerId: assignee },
        });
        // §7.9 (F-033): the transition applies locally and queues durably.
        await persistLocally(record.task, [assignedEvent]);
        await enqueueTransition(assignedEvent, record.task);
        return { ok: true, task: copyTask(record.task) };
      },

      /** D3 release: current owner or PM returns the task to "new". */
      async releaseTask(id): Promise<GroundworkTaskTransitionResult> {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to release tasks");
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        if (record.task.status !== "assigned") {
          return invalid(taskTransitionRefusal("release", record.task.status));
        }
        // F-025: the stored owner is canonical, so the comparison is too —
        // a verbatim mixed-case session would be locked out of its own task.
        const isOwner = record.task.ownerId === normalizeIdentity(user.email);
        if (!isOwner && user.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_OWNER_PERMISSION_MESSAGES.release,
          };
        }
        const previousOwnerId = record.task.ownerId ?? "";
        record.task.status = "new";
        record.task.ownerId = undefined;
        const releasedEvent = appendEvent({
          taskId: record.task.id,
          type: "released",
          actorId: normalizeIdentity(user.email),
          payload: { previousOwnerId },
        });
        // §7.9 (F-033): the transition applies locally and queues durably.
        await persistLocally(record.task, [releasedEvent]);
        await enqueueTransition(releasedEvent, record.task);
        return { ok: true, task: copyTask(record.task) };
      },

      /** §7.5/D2 completion: owner or PM, only from "assigned" (F-021). */
      async completeTask(
        id,
        input = {} as GroundworkCompleteTaskInput,
      ): Promise<GroundworkTaskTransitionResult> {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to complete tasks");
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        if (record.task.status !== "assigned") {
          return invalid(taskTransitionRefusal("complete", record.task.status));
        }
        // F-025: the stored owner is canonical, so the comparison is too —
        // a verbatim mixed-case session would be locked out of its own task.
        const isOwner = record.task.ownerId === normalizeIdentity(user.email);
        if (!isOwner && user.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_OWNER_PERMISSION_MESSAGES.complete,
          };
        }
        const validated = validateCompleteTask(input);
        if (!validated.ok) {
          return invalid(validated.message);
        }
        const payload: GroundworkTaskEventPayload = {
          photoRefs: validated.value.photos.map(photoRef),
        };
        if (validated.value.note !== undefined) {
          payload.note = validated.value.note;
        }
        record.task.status = "done";
        const completedEvent = appendEvent({
          taskId: record.task.id,
          type: "completed",
          actorId: normalizeIdentity(user.email),
          payload,
        });
        // §7.9 (F-033): the transition applies locally and queues durably;
        // the completion photos queue as blobRefs on the record.
        await persistLocally(record.task, [completedEvent]);
        await enqueueTransition(completedEvent, record.task, validated.value.photos);
        return { ok: true, task: copyTask(record.task) };
      },

      /** D3 tag correction: PM-only, any lifecycle stage (§7.17). */
      async updateTaskTags(
        id,
        update,
      ): Promise<GroundworkTaskTransitionResult> {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to change task tags");
        if (user.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_LIFECYCLE_MESSAGES.tagsPermission,
          };
        }
        const validated = validateTaskTags(update);
        if (!validated.ok) {
          return invalid(validated.message);
        }
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        if (validated.value.team !== undefined) {
          record.task.team =
            validated.value.team === null ? undefined : validated.value.team;
        }
        if (validated.value.specialtyTags !== undefined) {
          record.task.specialtyTags =
            validated.value.specialtyTags.length > 0
              ? validated.value.specialtyTags
              : undefined;
        }
        const taggedEvent = appendEvent({
          taskId: record.task.id,
          type: "tagged",
          actorId: normalizeIdentity(user.email),
          payload: {
            team: record.task.team ?? null,
            specialtyTags: record.task.specialtyTags ?? [],
          },
        });
        // §7.9 (F-033): the transition applies locally and queues durably.
        await persistLocally(record.task, [taggedEvent]);
        await enqueueTransition(taggedEvent, record.task);
        return { ok: true, task: copyTask(record.task) };
      },

      /** F-048 zone correction: PM-only, any lifecycle stage (§7.17). */
      async updateTaskZone(
        id,
        zoneId,
      ): Promise<GroundworkTaskTransitionResult> {
        await ensureModelLoaded();
        const user = currentUser();
        if (user === null) return signedOut("Sign in to change a task's zone");
        if (user.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_LIFECYCLE_MESSAGES.zonePermission,
          };
        }
        const validated = validateTaskZoneId(zoneId);
        if (!validated.ok) {
          return invalid(validated.message);
        }
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        // §7.17 correct-forward: the reference overwrites (or clears) the
        // current zone; the zoned event keeps prior value → new value
        // visible through the history walk.
        record.task.zoneId = validated.value;
        const zonedEvent = appendEvent({
          taskId: record.task.id,
          type: "zoned",
          actorId: normalizeIdentity(user.email),
          payload: { zoneId: record.task.zoneId ?? null },
        });
        // §7.9 (F-033): the transition applies locally and queues durably.
        await persistLocally(record.task, [zonedEvent]);
        await enqueueTransition(zonedEvent, record.task);
        return { ok: true, task: copyTask(record.task) };
      },

      /** §7.4 event history, oldest → newest (F-021). */
      async listTaskEvents(id): Promise<GroundworkListTaskEventsResult> {
        await ensureModelLoaded();
        if (currentUser() === null) return signedOut("Sign in to see task history");
        const record = findTask(id);
        if (record === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        const events = taskEvents
          .filter((event) => event.taskId === record.task.id)
          .map(copyEvent);
        return { ok: true, events };
      },
    },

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
