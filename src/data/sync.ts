import type {
  GroundworkConnectivity,
  GroundworkFlushResult,
  GroundworkOutboxRecord,
  GroundworkStoredBlob,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  OfflineStore,
} from "./types";
import type { OutboxQueue } from "./offline";

/**
 * M4 sync engine (F-035, §7.9/§7.17): ordered, idempotent, correct-forward
 * replay of the outbox to the backend. The engine owns the flush triggers
 * (connectivity return, app focus, and the manual retry hook the F-036 UI
 * builds on) and the retry policy (capped exponential backoff, poisoned
 * records parked); the backend implementations — the Supabase adapter's
 * real writes and the stub's simulated server — own the per-record replay
 * contract below. Records are never deleted: synced and refused are both
 * resolved states, and a refusal only makes the divergence visible.
 */

/**
 * What one replayed record did on the backend. "applied" and
 * "already-applied" are both successes (dedupe on the client-minted ids is
 * the idempotency contract); "refused" is a permanent server rejection
 * (recorded on the outbox record, never retried, never rolled back);
 * "failed" is transient (retried with backoff).
 */
export type SyncReplayResult =
  | {
      outcome: "applied" | "already-applied";
      /** The server-resolved task, for the local read model to converge on. */
      task?: GroundworkTask;
      /** The server-resolved event (photo refs substituted), likewise. */
      event?: GroundworkTaskEvent;
    }
  | { outcome: "refused"; message: string }
  | { outcome: "failed"; message: string };

/** What a replay needs from the local device (photo bytes, F-033's blobs). */
export interface SyncReplayContext {
  /** The queued photo's bytes, or null when the blob is missing. */
  getBlob(ref: string): Promise<GroundworkStoredBlob | null>;
}

/**
 * The backend side of the flush: both adapters implement it — the Supabase
 * adapter with real event/row writes + photo storage upload, the stub with a
 * simulated server store carrying the same contract (dedupe by client-minted
 * id, transition validation against the server's own state), so the E2E
 * suite exercises real flush semantics in stub mode (F-035 deliverable 1).
 */
export interface SyncBackend {
  replay(
    record: GroundworkOutboxRecord,
    ctx: SyncReplayContext,
  ): Promise<SyncReplayResult>;
}

/** Retry policy (F-035 deliverable 4): a record failing this many
 * consecutive attempts is poisoned — auto-retry stops and the F-036
 * pending-sync UI surfaces it; the manual retry hook may still force a pass. */
export const SYNC_MAX_AUTO_ATTEMPTS = 5;

/** Capped exponential backoff (F-035 deliverable 4): 1s, 2s, 4s, … capped. */
export const SYNC_BACKOFF_BASE_MS = 1000;
export const SYNC_BACKOFF_MAX_MS = 60_000;

/** Backoff before the NEXT attempt, from the attempts made so far. */
export function syncBackoffMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(
    SYNC_BACKOFF_BASE_MS * 2 ** (attempts - 1),
    SYNC_BACKOFF_MAX_MS,
  );
}

/** A poisoned record has burned its auto-retry budget (F-035 deliverable 4). */
export function isPoisonedOutboxRecord(record: GroundworkOutboxRecord): boolean {
  return record.state === "failed" && record.attempts >= SYNC_MAX_AUTO_ATTEMPTS;
}

/** Window-shaped focus listener target (injectable so node tests can fire
 * the focus trigger without a DOM). */
export interface SyncFocusTarget {
  addEventListener(type: "focus", listener: () => void): void;
  removeEventListener(type: "focus", listener: () => void): void;
}

export interface SyncEngineOptions {
  /** Defaults to the current time; injectable for deterministic backoff tests. */
  now?: () => string;
  /** Wire the auto triggers (connectivity return + app focus); default true. */
  autoTriggers?: boolean;
  /** Focus event target; defaults to the window when one exists. */
  focusTarget?: SyncFocusTarget;
  /** Applies a successful replay's resolved task + event to the adapter's
   * local read model (the supabase adapter's queued-failed records are not
   * applied locally until the replay succeeds — F-033). */
  applyLocal?: (task: GroundworkTask, event: GroundworkTaskEvent) => Promise<void>;
}

const EMPTY_RESULT: GroundworkFlushResult = {
  ran: false,
  synced: 0,
  refused: 0,
  failed: 0,
  deferred: 0,
};

/** Fresh copies of a payload (the seam returns copies everywhere). */
function copyPayload(payload: GroundworkTaskEventPayload): GroundworkTaskEventPayload {
  const copy = { ...payload };
  if (copy.photoRefs !== undefined) copy.photoRefs = [...copy.photoRefs];
  if (copy.specialtyTags !== undefined) copy.specialtyTags = [...copy.specialtyTags];
  return copy;
}

/**
 * Applies one lifecycle event's effect to a task the way the server would
 * (§7.9 server-side reconciliation, beyond dedupe the merge logic is out of
 * scope — the event carries its own effect). Returns a fresh task.
 */
export function applyEventToTask(
  task: GroundworkTask,
  event: GroundworkTaskEvent,
): GroundworkTask {
  const payload = event.payload;
  const next: GroundworkTask = { ...task };
  switch (event.type) {
    case "claimed":
    case "assigned":
      next.status = "assigned";
      next.ownerId = payload.ownerId;
      break;
    case "released":
      next.status = "new";
      next.ownerId = undefined;
      break;
    case "completed":
      next.status = "done";
      break;
    case "tagged":
      next.team = payload.team ?? undefined;
      next.specialtyTags =
        payload.specialtyTags !== undefined && payload.specialtyTags.length > 0
          ? [...payload.specialtyTags]
          : undefined;
      break;
    case "created":
      break;
  }
  return next;
}

/**
 * The sync engine (F-035): drains the outbox to the backend. One flush pass
 * replays eligible records — `pending`, and `failed` records inside the
 * retry budget whose backoff has elapsed — in `createdAt` order (enqueue
 * order breaks ties), so a task's transitions never overtake its capture.
 * A lifecycle record whose capture did not end synced THIS PASS is deferred
 * (stays pending): a transient capture failure must not cascade into
 * permanent not-found refusals for the events behind it. Successful replays
 * are marked synced (already-applied counts — dedupe is success); refusals
 * are marked refused with the message (correct-forward: recorded, never
 * retried, the local history keeps the attempt); failures mark failed with
 * the error and the backoff anchor (lastAttemptAt).
 */
export function createSyncEngine(
  store: OfflineStore,
  outbox: OutboxQueue,
  backend: SyncBackend,
  connectivity: GroundworkConnectivity,
  options: SyncEngineOptions = {},
) {
  const now = options.now ?? (() => new Date().toISOString());
  /** The window's focus events (the app-focus trigger), undefined outside a
   * browser — built once so start and stop share the same target. */
  const windowTarget: SyncFocusTarget | undefined =
    typeof window !== "undefined" && typeof window.addEventListener === "function"
      ? {
          addEventListener: (type, listener) => window.addEventListener(type, listener),
          removeEventListener: (type, listener) =>
            window.removeEventListener(type, listener),
        }
      : undefined;
  let running = false;
  let started = false;
  let unsubscribeOnline: (() => void) | null = null;
  let focusListener: (() => void) | null = null;

  /** Has the failed record's backoff elapsed since its last attempt? */
  function backoffElapsed(record: GroundworkOutboxRecord, atMs: number): boolean {
    if (record.lastAttemptAt === undefined) return true;
    const last = Date.parse(record.lastAttemptAt);
    if (Number.isNaN(last)) return true;
    return atMs >= last + syncBackoffMs(record.attempts);
  }

  async function flush(
    { force = false }: { force?: boolean } = {},
  ): Promise<GroundworkFlushResult> {
    if (!connectivity.online) {
      return { ...EMPTY_RESULT, skippedReason: "offline" };
    }
    if (running) {
      return { ...EMPTY_RESULT, skippedReason: "already-running" };
    }
    running = true;
    try {
      const atMs = Date.parse(now());
      const records = (await store.listOutboxRecords()).sort((a, b) =>
        a.createdAt === b.createdAt ? a.seq - b.seq : a.createdAt.localeCompare(b.createdAt),
      );
      const result: GroundworkFlushResult = {
        ran: true,
        synced: 0,
        refused: 0,
        failed: 0,
        deferred: 0,
      };
      /** This pass's capture outcomes, for the deferral rule above. */
      const captureOutcomes = new Map<string, "synced" | "refused" | "failed">();
      for (const record of records) {
        if (record.state !== "pending" && record.state !== "failed") continue;
        if (record.state === "failed") {
          const poisoned = isPoisonedOutboxRecord(record);
          if ((poisoned || !backoffElapsed(record, atMs)) && !force) {
            result.deferred += 1;
            continue;
          }
        }
        if (record.kind === "lifecycle-event" && "event" in record.payload) {
          const capture = captureOutcomes.get(record.payload.event.taskId);
          if (capture !== undefined && capture !== "synced") {
            result.deferred += 1;
            continue;
          }
        }
        // Per-record isolation: one throwing replay (or blob read) fails
        // that record — retried with backoff next trigger — instead of
        // aborting the pass mid-way; the auto triggers fire-and-forget, so
        // an escaping rejection would be unhandled (records stay pending,
        // nothing lost).
        let outcome: SyncReplayResult;
        try {
          outcome = await backend.replay(record, {
            getBlob: (ref) => store.getBlob(ref),
          });
        } catch (error) {
          outcome = {
            outcome: "failed",
            message:
              error instanceof Error
                ? error.message
                : "The sync backend is unavailable",
          };
        }
        switch (outcome.outcome) {
          case "refused": {
            await outbox.markRefused(record.id, outcome.message);
            result.refused += 1;
            if (record.kind === "create-task" && "task" in record.payload) {
              captureOutcomes.set(record.payload.task.id, "refused");
            }
            break;
          }
          case "failed": {
            await outbox.markFailed(record.id, outcome.message);
            result.failed += 1;
            if (record.kind === "create-task" && "task" in record.payload) {
              captureOutcomes.set(record.payload.task.id, "failed");
            }
            break;
          }
          default: {
            await outbox.markSynced(record.id);
            if (
              outcome.task !== undefined &&
              outcome.event !== undefined &&
              options.applyLocal !== undefined
            ) {
              await options.applyLocal(outcome.task, {
                ...outcome.event,
                payload: copyPayload(outcome.event.payload),
              });
            }
            result.synced += 1;
            if (record.kind === "create-task" && "task" in record.payload) {
              captureOutcomes.set(record.payload.task.id, "synced");
            }
            break;
          }
        }
      }
      return result;
    } finally {
      running = false;
    }
  }

  /** Wires the auto triggers (F-035 deliverable 1): a connectivity return
   * and an app-focus event each fire a flush; both fire-and-forget — a
   * flush that collides with one already running reports already-running
   * and the records wait for the next trigger. */
  function start(): void {
    if (started) return;
    started = true;
    unsubscribeOnline = connectivity.onChange((online) => {
      if (online) void flush();
    });
    const target = options.focusTarget ?? windowTarget;
    if (target !== undefined) {
      focusListener = () => void flush();
      target.addEventListener("focus", focusListener);
    }
  }

  function stop(): void {
    if (!started) return;
    started = false;
    unsubscribeOnline?.();
    unsubscribeOnline = null;
    const target = options.focusTarget ?? windowTarget;
    if (focusListener !== null && target !== undefined) {
      target.removeEventListener("focus", focusListener);
      focusListener = null;
    }
  }

  return {
    flush,
    start,
    stop,
  };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
