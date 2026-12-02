import type {
  GroundworkOutboxRecord,
  GroundworkStoredBlob,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskEventType,
} from "./types";
import { GROUNDWORK_TASK_STATUSES } from "./types";
import { TASK_LIFECYCLE_MESSAGES, taskTransitionRefusal } from "./task-validation";
import { completedPhotoPath, taskPhotoPath } from "./supabase";
import type { SyncBackend, SyncReplayContext, SyncReplayResult } from "./sync";
import { applyEventToTask } from "./sync";

/**
 * The stub adapter's simulated sync backend (F-035 deliverable 1): an
 * in-memory server store with the SAME contract the Supabase adapter's real
 * writes follow — dedupe on the client-minted task/event ids (a duplicate
 * replay is `already-applied`), transition validation against the server's
 * own state (a refused replay is `refused`), and photo objects stored under
 * the same deterministic paths. The E2E suite (stub mode) therefore
 * exercises real flush semantics; unit tests inspect the store through
 * snapshot().
 *
 * Photos are asserted by size/mime metadata only (the text-only working
 * agreement) — the simulated object store records metadata, never pixels.
 */

/** One simulated storage object's metadata (never the bytes themselves). */
export interface SimulatedPhoto {
  path: string;
  filename: string;
  mime: string;
  size: number;
}

/** A point-in-time read of the simulated server store (fresh copies). */
export interface SimulatedBackendSnapshot {
  tasks: GroundworkTask[];
  events: GroundworkTaskEvent[];
  photos: SimulatedPhoto[];
}

/** The task id a record's photos belong under (the owning task). */
function recordKey(record: GroundworkOutboxRecord): string {
  const payload = record.payload;
  if ("task" in payload) return payload.task.id;
  if ("event" in payload) return payload.event.taskId;
  return payload.taskId;
}

/**
 * The simulated server (F-035). Replay rules:
 * - create-task: dedupe on the task id — an existing row is `already-applied`
 *   (a missing created event is repaired; the row itself is never rewritten);
 *   otherwise the payload's task is stored with the uploaded photo paths.
 * - lifecycle-event: dedupe on the event id; a task the server never saw is
 *   `refused` (not-found); a transition the server's current state forbids is
 *   `refused` with the same messages the online path uses; otherwise the
 *   event's effect is applied to the server's OWN state (§7.9 — the server
 *   reconciles, it never copies the client's taskAfter).
 */
export function createSimulatedSyncBackend(): SyncBackend & {
  snapshot(): SimulatedBackendSnapshot;
} {
  const tasks = new Map<string, GroundworkTask>();
  const events = new Map<string, GroundworkTaskEvent>();
  const photos = new Map<string, SimulatedPhoto>();

  const refused = (message: string): SyncReplayResult => ({ outcome: "refused", message });

  /** Uploads a record's photos (metadata only) and returns the substituted
   * refs; null when the queued bytes are missing. */
  async function storePhotos(
    record: GroundworkOutboxRecord,
    ctx: SyncReplayContext,
    done: boolean,
  ): Promise<string[] | null> {
    const blobRefs = record.blobRefs ?? [];
    const paths: string[] = [];
    for (const [index, blobRef] of blobRefs.entries()) {
      const stored: GroundworkStoredBlob | null = await ctx.getBlob(blobRef.ref);
      if (stored === null) return null;
      const path = done
        ? completedPhotoPath(recordKey(record), index, blobRef.filename)
        : taskPhotoPath(recordKey(record), index, blobRef.filename);
      if (!photos.has(path)) {
        photos.set(path, {
          path,
          filename: blobRef.filename,
          mime: blobRef.mime,
          size: blobRef.size,
        });
      }
      paths.push(path);
    }
    return paths;
  }

  /** Replaces blob refs with the uploaded paths in a task's photoRefs
   * (index-wise, F-033's enqueue order); a photo-less task passes through. */
  function taskWithRefs(task: GroundworkTask, refs: string[] | null): GroundworkTask {
    if (refs === null) return { ...task };
    return { ...task, photoRefs: [...refs] };
  }

  function eventWithRefs(
    event: GroundworkTaskEvent,
    refs: string[] | null,
  ): GroundworkTaskEvent {
    if (refs === null) return event;
    const payload: GroundworkTaskEventPayload = { ...event.payload, photoRefs: [...refs] };
    return { ...event, payload };
  }

  return {
    async replay(record, ctx): Promise<SyncReplayResult> {
      if (record.kind === "photo-attach") {
        // No F-033 flow enqueues photo-attach records (photos ride their
        // owning mutation as blobRefs); replay would have no owner to
        // attach to, so the record is refused — recorded, never deleted.
        return refused("photo-attach records have no replay flow");
      }
      if (record.kind === "create-task" && "task" in record.payload) {
        const payload = record.payload;
        const existingTask = tasks.get(payload.task.id);
        if (existingTask !== undefined) {
          // Idempotent replay (dedupe on the client-minted task id):
          // repair a missing created event, never rewrite the row.
          const existingEvent = events.get(payload.createdEvent.id);
          if (existingEvent === undefined) {
            events.set(payload.createdEvent.id, payload.createdEvent);
          }
          return {
            outcome: "already-applied",
            task: existingTask,
            event: events.get(payload.createdEvent.id),
          };
        }
        const refs = await storePhotos(record, ctx, false);
        if (refs === null) {
          return { outcome: "failed", message: "Queued photo bytes are missing" };
        }
        const task = taskWithRefs(payload.task, refs);
        tasks.set(task.id, task);
        events.set(payload.createdEvent.id, payload.createdEvent);
        return { outcome: "applied", task, event: payload.createdEvent };
      }
      if ("event" in record.payload) {
        const payload = record.payload;
        const existingEvent = events.get(payload.event.id);
        if (existingEvent !== undefined) {
          // Idempotent replay (dedupe on the client-minted event id).
          const serverTask = tasks.get(payload.event.taskId);
          return {
            outcome: "already-applied",
            event: existingEvent,
            ...(serverTask === undefined ? {} : { task: serverTask }),
          };
        }
        const serverTask = tasks.get(payload.event.taskId);
        if (serverTask === undefined) {
          return refused(TASK_LIFECYCLE_MESSAGES.taskNotFound);
        }
        // Transition validation against the SERVER's own state (F-035
        // deliverable 3): a double-complete after reconnect is refused
        // with the same messages the online path uses.
        const status = serverTask.status;
        const eventType: GroundworkTaskEventType = payload.event.type;
        if (eventType === "claimed" && status !== "new") {
          return refused(taskTransitionRefusal("claim", status));
        }
        if (eventType === "assigned" && status === "done") {
          return refused(taskTransitionRefusal("assign", status));
        }
        if (eventType === "released" && status !== "assigned") {
          return refused(taskTransitionRefusal("release", status));
        }
        if (eventType === "completed" && status !== "assigned") {
          return refused(taskTransitionRefusal("complete", status));
        }
        if (
          !GROUNDWORK_TASK_STATUSES.includes(status) ||
          !(
            eventType === "claimed" ||
            eventType === "assigned" ||
            eventType === "released" ||
            eventType === "completed" ||
            eventType === "tagged"
          )
        ) {
          return refused("Unknown event type");
        }
        const refs = await storePhotos(record, ctx, eventType === "completed");
        if (refs === null && (record.blobRefs ?? []).length > 0) {
          return { outcome: "failed", message: "Queued photo bytes are missing" };
        }
        const event = eventWithRefs(payload.event, refs);
        const updated = applyEventToTask(serverTask, event);
        tasks.set(updated.id, updated);
        events.set(event.id, event);
        return { outcome: "applied", task: updated, event };
      }
      return refused("Unknown outbox record shape");
    },

    snapshot(): SimulatedBackendSnapshot {
      return {
        tasks: [...tasks.values()].map((task) => ({ ...task })),
        events: [...events.values()],
        photos: [...photos.values()].map((photo) => ({ ...photo })),
      };
    },
  };
}
