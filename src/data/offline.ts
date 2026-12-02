import type {
  GroundworkConnectivity,
  GroundworkManualConnectivity,
  GroundworkOutboxBlobRef,
  GroundworkOutboxRecord,
  GroundworkOutboxState,
  GroundworkOutboxPayload,
  GroundworkOutboxKind,
  GroundworkStoredBlob,
  GroundworkStoredTask,
  GroundworkStoredTaskEvent,
  OfflineStore,
} from "./types";

/**
 * M4 offline machinery (F-033, §7.9): the durable offline store backing the
 * outbox and the local read model, the connectivity seam, and the outbox
 * queue both adapters route writes through. The seam TYPES live in
 * types.ts (the single typed boundary); this module holds the
 * implementations — IndexedDB in the app, an in-memory implementation for
 * unit tests (the seam's own abstraction, per the F-033 spec), and the
 * queue/state-transition logic shared by both adapters.
 */

/**
 * Client-minted ids (F-033 deliverable 2): outbox record ids and blob refs
 * are minted on the client at enqueue time so every record is self-contained
 * and replay (F-035) is idempotent. crypto.randomUUID requires a secure
 * context; the fallback keeps plain-http LAN deployments working (same rule
 * as the supabase adapter's task/event ids).
 */
export function mintClientId(prefix: string): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/**
 * Manual connectivity for tests (F-033): starts at the given state and
 * changes only when setOnline is called — no globals, fully deterministic.
 * Fires onChange only on actual transitions, like the browser events do.
 */
export function createManualConnectivity(
  initialOnline = true,
): GroundworkManualConnectivity {
  let online = initialOnline;
  const listeners = new Set<(online: boolean) => void>();
  return {
    get online() {
      return online;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOnline(next) {
      if (next === online) return;
      online = next;
      for (const listener of [...listeners]) listener(next);
    },
  };
}

/**
 * The app's connectivity (F-033): navigator.onLine plus the online/offline
 * window events. Outside a browser (node tests) there is no navigator — the
 * state stays whatever it started at (online), with no events to observe.
 */
export function createDefaultConnectivity(): GroundworkConnectivity {
  const initialOnline =
    typeof navigator !== "undefined" && typeof navigator.onLine === "boolean"
      ? navigator.onLine
      : true;
  const manual = createManualConnectivity(initialOnline);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("online", () => manual.setOnline(true));
    window.addEventListener("offline", () => manual.setOnline(false));
  }
  return manual;
}

/** The mutable backing state of the in-memory store (shared across
 * instances to simulate a reload in durability tests — F-033). */
export interface InMemoryOfflineState {
  outbox: Map<string, GroundworkOutboxRecord>;
  tasks: Map<string, GroundworkStoredTask>;
  events: Map<string, GroundworkStoredTaskEvent>;
  blobs: Map<string, GroundworkStoredBlob>;
  nextSeq: number;
}

export function createInMemoryOfflineState(): InMemoryOfflineState {
  return {
    outbox: new Map(),
    tasks: new Map(),
    events: new Map(),
    blobs: new Map(),
    nextSeq: 1,
  };
}

/**
 * In-memory OfflineStore (F-033): the unit-test implementation of the seam.
 * Pass a shared InMemoryOfflineState to two store instances to simulate a
 * page reload — everything written through one is read back through the
 * other. Every read/write clones (structuredClone), so callers can never
 * hold or mutate the store's state (same rule as the stub's copy helpers).
 */
export function createInMemoryOfflineStore(
  shared: InMemoryOfflineState = createInMemoryOfflineState(),
): OfflineStore {
  const nextSeq = (): number => {
    const seq = shared.nextSeq;
    shared.nextSeq += 1;
    return seq;
  };

  async function putOutboxRecord(
    record: GroundworkOutboxRecord,
  ): Promise<GroundworkOutboxRecord> {
    const existing = shared.outbox.get(record.id);
    const seq = existing !== undefined ? existing.seq : nextSeq();
    const stored: GroundworkOutboxRecord = { ...record, seq };
    shared.outbox.set(record.id, structuredClone(stored));
    return structuredClone(stored);
  }

  return {
    putOutboxRecord,
    async getOutboxRecord(id) {
      const stored = shared.outbox.get(id);
      return stored === undefined ? null : structuredClone(stored);
    },
    async listOutboxRecords() {
      return [...shared.outbox.values()]
        .sort((a, b) => a.seq - b.seq)
        .map((record) => structuredClone(record));
    },

    async putTask(task) {
      const existing = shared.tasks.get(task.id);
      const seq = existing !== undefined ? existing.seq : nextSeq();
      const stored: GroundworkStoredTask = { seq, task: structuredClone(task) };
      shared.tasks.set(task.id, stored);
      return structuredClone(stored);
    },
    async listTasks() {
      return [...shared.tasks.values()]
        .sort((a, b) => a.seq - b.seq)
        .map((record) => structuredClone(record));
    },

    async putTaskEvent(event) {
      const existing = shared.events.get(event.id);
      const seq = existing !== undefined ? existing.seq : nextSeq();
      const stored: GroundworkStoredTaskEvent = {
        seq,
        event: structuredClone(event),
      };
      shared.events.set(event.id, stored);
      return structuredClone(stored);
    },
    async listTaskEvents() {
      return [...shared.events.values()]
        .sort((a, b) => a.seq - b.seq)
        .map((record) => structuredClone(record));
    },

    async putBlob(ref, bytes, meta) {
      const stored: GroundworkStoredBlob = {
        ref,
        bytes: structuredClone(bytes),
        filename: meta.filename,
        mime: meta.mime,
        size: bytes.length,
      };
      shared.blobs.set(ref, stored);
      return { ref: stored.ref, filename: stored.filename, mime: stored.mime, size: stored.size };
    },
    async getBlobMeta(ref) {
      const stored = shared.blobs.get(ref);
      return stored === undefined
        ? null
        : { ref: stored.ref, filename: stored.filename, mime: stored.mime, size: stored.size };
    },
    async getBlob(ref) {
      const stored = shared.blobs.get(ref);
      return stored === undefined ? null : structuredClone(stored);
    },
  };
}

/**
 * The IndexedDB implementation (F-033 deliverable 1): the durable store the
 * app uses. One database, five object stores (outbox, tasks, task_events,
 * blobs, meta), every record wrapped as { key, seq, value } keyed by its
 * natural id so re-puts keep the original seq and list() returns seq order.
 * Seqs are derived from the store contents (max + 1) inside the put
 * transaction — no separate counter round-trip, and the order survives a
 * reload by construction.
 */

/** One database name for the app's durable store (namespaced). */
export const OFFLINE_DB_NAME = "groundwork.offline.v1";

const OUTBOX_STORE = "outbox";
const TASKS_STORE = "tasks";
const EVENTS_STORE = "task_events";
const BLOBS_STORE = "blobs";
const ALL_OBJECT_STORES = [
  OUTBOX_STORE,
  TASKS_STORE,
  EVENTS_STORE,
  BLOBS_STORE,
] as const;

/** Internal persistence wrapper: { key, seq, value } with keyPath "key". */
interface StoredWrapper<T> {
  key: string;
  seq: number;
  value: T;
}

function awaitRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function awaitTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export interface IndexedDbOfflineStoreOptions {
  /** Defaults to OFFLINE_DB_NAME. */
  databaseName?: string;
  /** Injectable for tests; defaults to the global indexedDB factory. */
  idbFactory?: IDBFactory;
}

export function createIndexedDbOfflineStore(
  options: IndexedDbOfflineStoreOptions = {},
): OfflineStore {
  // The production default: in a browser the global `indexedDB` exists, so a
  // store created without options (createDefaultOfflineStore's browser path)
  // uses it. Plain node has neither an injected factory nor the global — the
  // store then fails loudly instead of silently losing durability.
  const factory =
    options.idbFactory ??
    (typeof indexedDB !== "undefined" ? indexedDB : undefined);
  const databaseName = options.databaseName ?? OFFLINE_DB_NAME;
  let dbPromise: Promise<IDBDatabase> | null = null;

  function openDb(): Promise<IDBDatabase> {
    if (dbPromise === null) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (factory === undefined) {
          reject(new Error("IndexedDB is not available in this environment"));
          return;
        }
        const request = factory.open(databaseName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const storeName of ALL_OBJECT_STORES) {
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName, { keyPath: "key" });
            }
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("Could not open the offline store"));
      });
    }
    return dbPromise;
  }

  /** Lists one store's values, seq-ascending (the primary ordering). */
  async function listValues<T>(storeName: string): Promise<T[]> {
    const db = await openDb();
    const transaction = db.transaction(storeName, "readonly");
    const wrappers = await awaitRequest(
      transaction.objectStore(storeName).getAll() as IDBRequest<
        Array<StoredWrapper<T>>
      >,
    );
    return wrappers
      .sort((a, b) => a.seq - b.seq)
      .map((wrapper) => structuredClone(wrapper.value));
  }

  async function getWrapper<T>(
    storeName: string,
    key: string,
  ): Promise<StoredWrapper<T> | null> {
    const db = await openDb();
    const transaction = db.transaction(storeName, "readonly");
    const wrapper = (await awaitRequest(
      transaction.objectStore(storeName).get(key) as IDBRequest<
        StoredWrapper<T> | undefined
      >,
    )) as StoredWrapper<T> | undefined;
    return wrapper === undefined ? null : wrapper;
  }

  /**
   * Put-semantics write keyed by `key`: an existing wrapper keeps its seq,
   * a new one gets max(seq) + 1. The get, the seq scan, and the put all
   * chain inside the same transaction's success handlers (no await between
   * them) so the transaction never deactivates mid-write; `makeValue` builds
   * the stored value once the seq is known (store-assigned seqs ride INSIDE
   * the value too — see GroundworkStoredTask.seq).
   */
  function putStored<T>(
    storeName: string,
    key: string,
    makeValue: (seq: number) => T,
  ): Promise<T> {
    return openDb().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const transaction = db.transaction(storeName, "readwrite");
          const store = transaction.objectStore(storeName);
          let result: T | null = null;
          let settled = false;
          const fail = (error?: DOMException | Error | null) => {
            if (!settled) {
              settled = true;
              reject(error ?? new Error("IndexedDB request failed"));
            }
          };
          const getRequest = store.get(key);
          getRequest.onsuccess = () => {
            const existing = getRequest.result as StoredWrapper<T> | undefined;
            if (existing !== undefined) {
              result = makeValue(existing.seq);
              store.put({ key, seq: existing.seq, value: result });
              return;
            }
            const getAllRequest = store.getAll();
            getAllRequest.onsuccess = () => {
              const wrappers = (getAllRequest.result ??
                []) as Array<StoredWrapper<T>>;
              const seq =
                wrappers.length === 0
                  ? 1
                  : Math.max(...wrappers.map((wrapper) => wrapper.seq)) + 1;
              result = makeValue(seq);
              store.put({ key, seq, value: result });
            };
            getAllRequest.onerror = () => fail(getAllRequest.error);
          };
          getRequest.onerror = () => fail(getRequest.error);
          void awaitTransaction(transaction).then(
            () => {
              if (result === null) {
                fail(new Error("IndexedDB put stored no value"));
                return;
              }
              if (!settled) {
                settled = true;
                resolve(structuredClone(result));
              }
            },
            (error: unknown) => fail(error as DOMException | null),
          );
        }),
    );
  }

  async function putOutboxRecord(
    record: GroundworkOutboxRecord,
  ): Promise<GroundworkOutboxRecord> {
    return putStored<GroundworkOutboxRecord>(
      OUTBOX_STORE,
      record.id,
      (seq) => ({ ...record, seq }),
    );
  }

  return {
    putOutboxRecord,
    async getOutboxRecord(id) {
      const wrapper = await getWrapper<GroundworkOutboxRecord>(OUTBOX_STORE, id);
      return wrapper === null ? null : structuredClone(wrapper.value);
    },
    listOutboxRecords: () => listValues<GroundworkOutboxRecord>(OUTBOX_STORE),

    async putTask(task) {
      return putStored<GroundworkStoredTask>(TASKS_STORE, task.id, (seq) => ({
        seq,
        task,
      }));
    },
    listTasks: () => listValues<GroundworkStoredTask>(TASKS_STORE),

    async putTaskEvent(event) {
      return putStored<GroundworkStoredTaskEvent>(
        EVENTS_STORE,
        event.id,
        (seq) => ({ seq, event }),
      );
    },
    listTaskEvents: () => listValues<GroundworkStoredTaskEvent>(EVENTS_STORE),

    async putBlob(ref, bytes, meta) {
      const db = await openDb();
      const transaction = db.transaction(BLOBS_STORE, "readwrite");
      const store = transaction.objectStore(BLOBS_STORE);
      const stored: GroundworkStoredBlob = {
        ref,
        bytes,
        filename: meta.filename,
        mime: meta.mime,
        size: bytes.length,
      };
      store.put({ key: ref, seq: 0, value: stored });
      await awaitTransaction(transaction);
      return { ref, filename: meta.filename, mime: meta.mime, size: bytes.length };
    },
    async getBlobMeta(ref) {
      const wrapper = await getWrapper<GroundworkStoredBlob>(BLOBS_STORE, ref);
      if (wrapper === null) return null;
      const { ref: blobRef, filename, mime, size } = wrapper.value;
      return { ref: blobRef, filename, mime, size };
    },
    async getBlob(ref) {
      const wrapper = await getWrapper<GroundworkStoredBlob>(BLOBS_STORE, ref);
      return wrapper === null ? null : structuredClone(wrapper.value);
    },
  };
}

/**
 * The app's offline store (F-033): IndexedDB where the environment provides
 * it (the browser); the in-memory implementation stands in where it does not
 * (node tests) — durability is then only provided by injecting a shared
 * store, which is exactly what the unit suites do.
 */
export function createDefaultOfflineStore(): OfflineStore {
  if (typeof indexedDB !== "undefined") {
    return createIndexedDbOfflineStore();
  }
  return createInMemoryOfflineStore();
}

/** Input for OutboxQueue.enqueue (F-033): the record fields the caller
 * decides; id, state, attempts, and createdAt are the queue's business. */
export interface OutboxEnqueueInput {
  kind: GroundworkOutboxKind;
  payload: GroundworkOutboxPayload;
  blobRefs?: GroundworkOutboxBlobRef[];
}

/**
 * The states whose referenced tasks are authoritative locally (F-033):
 * pending records have not synced; failed records will be retried (F-035).
 * "refused" records are RESOLVED (the server rejected the event, F-035) —
 * they confer no local authority: hydration may converge the task row to
 * the server's reconciled state, while the local event history keeps the
 * refused attempt visible (events are never removed, §7.17).
 */
export const LOCAL_AUTHORITATIVE_OUTBOX_STATES: readonly GroundworkOutboxState[] =
  ["pending", "failed"];

export interface OutboxQueueOptions {
  /** Defaults to the current time; injectable for deterministic tests. */
  now?: () => string;
}

/**
 * The outbox queue (F-033): enqueue/state-transition logic over an
 * OfflineStore, shared by both adapters so records behave identically on the
 * stub and Supabase paths. enqueue marks a record pending; the adapter's own
 * network attempt (online only) then marks it synced on success or failed
 * with the error (attempts incremented) — offline records simply stay
 * pending until F-035's flush drains them.
 */
export function createOutboxQueue(
  store: OfflineStore,
  options: OutboxQueueOptions = {},
) {
  const now = options.now ?? (() => new Date().toISOString());

  async function enqueue(
    input: OutboxEnqueueInput,
  ): Promise<GroundworkOutboxRecord> {
    const record: GroundworkOutboxRecord = {
      id: mintClientId("outbox"),
      kind: input.kind,
      payload: input.payload,
      ...(input.blobRefs === undefined ? {} : { blobRefs: input.blobRefs }),
      state: "pending",
      attempts: 0,
      createdAt: now(),
      seq: 0,
    };
    return store.putOutboxRecord(record);
  }

  /** Task ids referenced by records in the given states, for the read
   * model's local-first overlay (hydration must never overwrite them). */
  async function referencedTaskIds(
    states: readonly GroundworkOutboxState[] = LOCAL_AUTHORITATIVE_OUTBOX_STATES,
  ): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const record of await store.listOutboxRecords()) {
      if (!states.includes(record.state)) continue;
      const payload = record.payload;
      if ("task" in payload) ids.add(payload.task.id);
      else if ("event" in payload) ids.add(payload.event.taskId);
      else ids.add(payload.taskId);
    }
    return ids;
  }

  return {
    enqueue,
    list: () => store.listOutboxRecords(),
    /** pending/failed → synced (a successful network write or flush). */
    async markSynced(
      id: string,
    ): Promise<GroundworkOutboxRecord | null> {
      const record = await store.getOutboxRecord(id);
      if (record === null) return null;
      return store.putOutboxRecord({ ...record, state: "synced" });
    },
    /** pending/synced → failed: attempts increment, the error is kept for
     * the UI (F-036) and the retry budget (F-035); `at` (default now)
     * anchors the capped backoff (F-035). */
    async markFailed(
      id: string,
      error: string,
      at?: string,
    ): Promise<GroundworkOutboxRecord | null> {
      const record = await store.getOutboxRecord(id);
      if (record === null) return null;
      return store.putOutboxRecord({
        ...record,
        state: "failed",
        attempts: record.attempts + 1,
        lastAttemptAt: at ?? now(),
        lastError: error,
      });
    },
    /** → refused (F-035): the server rejected the replay (invalid
     * transition, unknown task, permission) — the message is recorded on
     * the resolved record and the attempt counted; the record is never
     * retried or deleted (§7.17 correct-forward). */
    async markRefused(
      id: string,
      error: string,
      at?: string,
    ): Promise<GroundworkOutboxRecord | null> {
      const record = await store.getOutboxRecord(id);
      if (record === null) return null;
      return store.putOutboxRecord({
        ...record,
        state: "refused",
        attempts: record.attempts + 1,
        lastAttemptAt: at ?? now(),
        lastError: error,
      });
    },
    referencedTaskIds,
  };
}

export type OutboxQueue = ReturnType<typeof createOutboxQueue>;
