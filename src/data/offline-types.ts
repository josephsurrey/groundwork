/**
 * The M4 offline seam's types (F-033/F-035) — split out of types.ts for
 * F-074 (types.ts crossed the 700-line module budget, F-041; the
 * zone/overlay/schedule split precedent) and re-exported through "./types"
 * so every existing import path keeps working.
 */

import type { GroundworkTask, GroundworkTaskEvent } from "./types";

/**
 * M4 connectivity seam (F-033, §7.9): whether the device currently has
 * network connectivity. In the app this wraps navigator.onLine plus the
 * online/offline window events; tests inject a manual implementation
 * (GroundworkManualConnectivity) to simulate going offline. Adapters consult
 * it before attempting any network write — with connectivity down, writes
 * enqueue into the outbox and never touch the network.
 */
export interface GroundworkConnectivity {
  readonly online: boolean;
  /** Subscribes to online/offline transitions; returns an unsubscribe fn. */
  onChange(listener: (online: boolean) => void): () => void;
}

/** GroundworkConnectivity with test control over the state (F-033). */
export interface GroundworkManualConnectivity extends GroundworkConnectivity {
  setOnline(online: boolean): void;
}

/**
 * What one outbox record replays (F-033, §7.9). create-task replays a full
 * capture (task row + created event); lifecycle-event replays one transition
 * (event + the task state after it); photo-attach is reserved for flows
 * where a photo must attach to an already-identified task/event without its
 * owning mutation (F-033's flows attach photos as blobRefs on their owning
 * record instead — see GroundworkOutboxRecord).
 */
export type GroundworkOutboxKind =
  | "create-task"
  | "lifecycle-event"
  | "photo-attach";

/** Outbox record lifecycle (F-033): pending → synced, or pending → failed.
 * F-035 adds the resolved-refused state: a replayed record the server
 * refuses is marked refused with the message — recorded, never retried,
 * never deleted (§7.17 correct-forward). */
export type GroundworkOutboxState = "pending" | "failed" | "synced" | "refused";

/**
 * One queued photo, by reference: the bytes live in the durable blob store
 * (OfflineStore.putBlob); the record carries size/mime METADATA only (the
 * text-only working agreement — blobs are asserted by metadata, never
 * pixels). Offline/failed records point the owning payload's photoRefs at
 * these refs; replay (F-035) uploads the bytes and substitutes the real
 * storage paths.
 */
export interface GroundworkOutboxBlobRef {
  /** Key of the photo bytes in the durable blob store. */
  ref: string;
  filename: string;
  mime: string;
  /** Byte length of the stored photo. */
  size: number;
}

/** Payload of a create-task record (F-033): the client-built task plus its
 * created event, self-contained and idempotent on replay (both ids were
 * minted client-side at capture time). */
export interface GroundworkCreateTaskOutboxPayload {
  task: GroundworkTask;
  createdEvent: GroundworkTaskEvent;
}

/** Payload of a lifecycle-event record (F-033): the transition event plus
 * the task state after it was applied locally. */
export interface GroundworkLifecycleEventOutboxPayload {
  event: GroundworkTaskEvent;
  taskAfter: GroundworkTask;
}

/** Payload of a photo-attach record (F-033): one photo attaching to a task,
 * optionally to one of its lifecycle events. */
export interface GroundworkPhotoAttachOutboxPayload {
  taskId: string;
  eventId?: string;
  /** Position among the owning mutation's photos (0-based). */
  index: number;
}

export type GroundworkOutboxPayload =
  | GroundworkCreateTaskOutboxPayload
  | GroundworkLifecycleEventOutboxPayload
  | GroundworkPhotoAttachOutboxPayload;

/**
 * One durable outbox record (F-033, §7.9): a queued mutation, self-contained
 * for idempotent replay (client-minted ids ride inside the payload). Records
 * are append-corrected: state transitions rewrite the record in place, the
 * queue never deletes (flush/prune is F-035's concern).
 */
export interface GroundworkOutboxRecord {
  /** Client-minted id, stable across replay attempts. */
  id: string;
  kind: GroundworkOutboxKind;
  payload: GroundworkOutboxPayload;
  /** Photos attached to this record; bytes live in the blob store. */
  blobRefs?: GroundworkOutboxBlobRef[];
  state: GroundworkOutboxState;
  /** Network attempts made so far (the first failure sets this to 1). */
  attempts: number;
  /** ISO timestamp of enqueue. */
  createdAt: string;
  /** ISO timestamp of the last network attempt (the retry policy's backoff
   * anchor, F-035); absent until the first attempt happens. */
  lastAttemptAt?: string;
  lastError?: string;
  /** Store-assigned monotonic sequence (enqueue order); internal. */
  seq: number;
}

/** A local read-model task as persisted, with the store's ordering seq. */
export interface GroundworkStoredTask {
  seq: number;
  task: GroundworkTask;
}

/** A local read-model event as persisted, with the store's ordering seq. */
export interface GroundworkStoredTaskEvent {
  seq: number;
  event: GroundworkTaskEvent;
}

/** Photo bytes as persisted in the durable blob store (F-033). */
export interface GroundworkStoredBlob {
  ref: string;
  bytes: Uint8Array;
  filename: string;
  mime: string;
  size: number;
}

/**
 * The durable offline store behind the M4 seam (F-033): the outbox queue,
 * the local read model (tasks + events), and photo blob bytes. The app uses
 * the IndexedDB implementation; unit tests use the seam's own in-memory
 * implementation (F-033 spec, builder's choice). Every write is
 * put-semantics keyed by id (an existing id keeps its original seq), and
 * every read returns fresh copies.
 */
export interface OfflineStore {
  putOutboxRecord(
    record: GroundworkOutboxRecord,
  ): Promise<GroundworkOutboxRecord>;
  getOutboxRecord(id: string): Promise<GroundworkOutboxRecord | null>;
  /** All records, enqueue order (seq ascending). */
  listOutboxRecords(): Promise<GroundworkOutboxRecord[]>;
  putTask(task: GroundworkTask): Promise<GroundworkStoredTask>;
  /** All tasks, creation order (seq ascending). */
  listTasks(): Promise<GroundworkStoredTask[]>;
  putTaskEvent(event: GroundworkTaskEvent): Promise<GroundworkStoredTaskEvent>;
  /** All events, append order (seq ascending). */
  listTaskEvents(): Promise<GroundworkStoredTaskEvent[]>;
  putBlob(
    ref: string,
    bytes: Uint8Array,
    meta: { filename: string; mime: string },
  ): Promise<GroundworkOutboxBlobRef>;
  getBlobMeta(ref: string): Promise<GroundworkOutboxBlobRef | null>;
  getBlob(ref: string): Promise<GroundworkStoredBlob | null>;
}

/**
 * The offline surface on the data seam (F-033): connectivity state plus a
 * read-only view of the durable outbox, and — since F-035 — the sync
 * engine's flush. The adapters wire the auto triggers (connectivity return,
 * app focus) at creation; flush() is the manual retry hook. Flushing is
 * always safe to call: offline or while a pass is already running it
 * reports skippedReason and changes nothing.
 */
export interface GroundworkOffline {
  connectivity: GroundworkConnectivity;
  /** All outbox records, enqueue-ordered (oldest first). */
  listRecords(): Promise<GroundworkOutboxRecord[]>;
  /**
   * F-035: the manual retry hook — replays eligible records (pending, and
   * failed inside the retry budget) through the backend now. With
   * `force`, the backoff wait and the poisoned parking are overridden for
   * one explicit pass (the F-036 pending-sync UI's retry button).
   */
  flush(options?: { force?: boolean }): Promise<GroundworkFlushResult>;
}

/** One flush pass's tally (F-035). "synced" counts records resolved applied
 * or already-applied (dedupe is success); "refused" counts records resolved
 * refused (recorded, never retried); "deferred" counts records intentionally
 * not attempted this pass (backoff wait, poisoned parking, or their task's
 * capture did not sync this pass). */
export interface GroundworkFlushResult {
  /** false when the pass did not run; skippedReason says why. */
  ran: boolean;
  /** Why the pass did not run; absent when ran. */
  skippedReason?: "offline" | "already-running";
  synced: number;
  refused: number;
  failed: number;
  deferred: number;
}
