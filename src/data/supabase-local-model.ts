import { mintClientId } from "./offline";
import type { OutboxQueue } from "./offline";
import type {
  GroundworkNewTaskPhoto,
  GroundworkOutboxBlobRef,
  GroundworkOutboxPayload,
  GroundworkStoredTask,
  GroundworkStoredTaskEvent,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskQueueFilter,
  OfflineStore,
} from "./types";
import type { SupabaseTaskEventRow, SupabaseTaskRow } from "./supabase-client";
import { rowToEvent, rowToTask } from "./supabase-rows";

/**
 * The local read model the offline paths serve (F-033, §7.9): tasks +
 * events hydrated from successful online reads and updated by every
 * optimistic apply, durable via the offline store, plus the optimistic
 * apply / durable-blob / failed-enqueue helpers the write paths share.
 */
export interface SupabaseLocalModel {
  ensureModelLoaded(): Promise<void>;
  applyLocally(task: GroundworkTask, event: GroundworkTaskEvent): Promise<void>;
  copyLocalTask(task: GroundworkTask): GroundworkTask;
  storePhotoBlobs(
    photos: GroundworkNewTaskPhoto[],
  ): Promise<{ refs: string[]; blobRefs: GroundworkOutboxBlobRef[] }>;
  queueFailedRecord(
    input: {
      kind: "create-task" | "lifecycle-event";
      payload: GroundworkOutboxPayload;
    },
    message: string,
    blobRefs?: GroundworkOutboxBlobRef[],
  ): Promise<{ ok: false; reason: "unavailable"; message: string }>;
  localRecentTasks(bounded: number): GroundworkTask[];
  localQueues(filter: GroundworkTaskQueueFilter): GroundworkTask[];
  localEventsFor(taskId: string): GroundworkTaskEvent[];
  findLocalTask(id: string): GroundworkTask | undefined;
  hydrateTasks(rows: SupabaseTaskRow[]): Promise<void>;
  hydrateEvents(rows: SupabaseTaskEventRow[]): Promise<void>;
}

/**
 * Builds the local read model over the durable offline store and the outbox
 * queue (the same instances the provider wires, so enqueues and hydration
 * agree — F-033). Task objects handed out are the live model records:
 * offline transitions mutate them in place before committing (F-033).
 */
export function createLocalModel(
  offlineStore: OfflineStore,
  outbox: OutboxQueue,
): SupabaseLocalModel {
  /** The local read model: tasks + events hydrated from successful online
   * reads and updated by every optimistic apply (durable via the store). */
  const localTasks: GroundworkStoredTask[] = [];
  const localEvents: GroundworkStoredTaskEvent[] = [];
  let modelLoaded: Promise<void> | null = null;
  async function ensureModelLoaded(): Promise<void> {
    if (modelLoaded === null) {
      modelLoaded = (async () => {
        const [tasks, events] = await Promise.all([
          offlineStore.listTasks(),
          offlineStore.listTaskEvents(),
        ]);
        localTasks.push(...tasks);
        localEvents.push(...events);
      })();
    }
    return modelLoaded;
  }

  /** Applies one task to the local read model and the durable store. */
  async function applyTaskLocally(task: GroundworkTask): Promise<void> {
    const stored = await offlineStore.putTask(task);
    const index = localTasks.findIndex((record) => record.task.id === task.id);
    if (index === -1) localTasks.push(stored);
    else localTasks[index] = stored;
  }

  /** Appends one event to the local read model and the durable store. */
  async function applyEventLocally(event: GroundworkTaskEvent): Promise<void> {
    if (localEvents.some((record) => record.event.id === event.id)) return;
    const stored = await offlineStore.putTaskEvent(event);
    localEvents.push(stored);
  }

  /** Optimistic apply: task + event land in the local read model together. */
  async function applyLocally(
    task: GroundworkTask,
    event: GroundworkTaskEvent,
  ): Promise<void> {
    await Promise.all([applyTaskLocally(task), applyEventLocally(event)]);
  }

  /** Queues photo bytes in the durable blob store; returns the local refs
   * (the payload's photoRefs while offline — replay, F-035, uploads the
   * bytes and substitutes the real storage paths) and the record's blobRefs
   * (size/mime metadata only — the text-only working agreement). */
  async function storePhotoBlobs(
    photos: GroundworkNewTaskPhoto[],
  ): Promise<{ refs: string[]; blobRefs: GroundworkOutboxBlobRef[] }> {
    const refs: string[] = [];
    const blobRefs: GroundworkOutboxBlobRef[] = [];
    for (const photo of photos) {
      const ref = mintClientId("photo");
      const stored = await offlineStore.putBlob(ref, photo.bytes, {
        filename: photo.filename,
        mime: photo.mime,
      });
      refs.push(stored.ref);
      blobRefs.push(stored);
    }
    return { refs, blobRefs };
  }

  /** Queues a failed network write (F-033): the record carries everything
   * replay (F-035) needs, marked failed with the error; the write is NOT
   * applied locally — the caller was told unavailable, and F-035's flush
   * applies it when the replay succeeds. */
  async function queueFailedRecord(
    input: {
      kind: "create-task" | "lifecycle-event";
      payload: GroundworkOutboxPayload;
    },
    message: string,
    blobRefs: GroundworkOutboxBlobRef[] = [],
  ): Promise<{ ok: false; reason: "unavailable"; message: string }> {
    const record = await outbox.enqueue({
      kind: input.kind,
      payload: input.payload,
      ...(blobRefs.length > 0 ? { blobRefs } : {}),
    });
    await outbox.markFailed(record.id, message);
    return { ok: false, reason: "unavailable", message };
  }

  /** Offline reads serve the local read model with the same ordering and
   * filter semantics as the stub's in-memory reads (§7.15 phase 1). */
  function copyLocalTask(task: GroundworkTask): GroundworkTask {
    return {
      ...task,
      photoRefs: [...task.photoRefs],
      location: { ...task.location },
      resident: task.resident === undefined ? undefined : { ...task.resident },
      specialtyTags:
        task.specialtyTags === undefined ? undefined : [...task.specialtyTags],
    };
  }

  function localRecentTasks(bounded: number): GroundworkTask[] {
    return [...localTasks]
      .sort((a, b) =>
        a.task.createdAt === b.task.createdAt
          ? b.seq - a.seq
          : b.task.createdAt.localeCompare(a.task.createdAt),
      )
      .slice(0, bounded)
      .map((record) => copyLocalTask(record.task));
  }

  function localQueues(filter: GroundworkTaskQueueFilter): GroundworkTask[] {
    const includeDone = filter.includeDone === true;
    return [...localTasks]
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
      .map((record) => copyLocalTask(record.task));
  }

  function localEventsFor(taskId: string): GroundworkTaskEvent[] {
    return localEvents
      .filter((record) => record.event.taskId === taskId)
      .sort((a, b) => a.seq - b.seq)
      .map((record) => ({
        ...record.event,
        payload: {
          ...record.event.payload,
          ...(record.event.payload.photoRefs === undefined
            ? {}
            : { photoRefs: [...record.event.payload.photoRefs] }),
          ...(record.event.payload.specialtyTags === undefined
            ? {}
            : { specialtyTags: [...record.event.payload.specialtyTags] }),
        },
      }));
  }

  /** The village-scoped task from the local read model (offline reads and
   * offline transitions; the online path reads the row over the network). */
  function findLocalTask(id: string): GroundworkTask | undefined {
    const normalized = id.trim();
    return localTasks.find((record) => record.task.id === normalized)?.task;
  }

  /** Hydrates the local read model from a successful online read; tasks
   * referenced by pending/failed outbox records keep their local-first
   * version — hydration never overwrites unsynced work (F-033). */
  async function hydrateTasks(rows: SupabaseTaskRow[]): Promise<void> {
    const localFirst = await outbox.referencedTaskIds();
    for (const row of rows) {
      if (localFirst.has(row.id)) continue;
      await applyTaskLocally(rowToTask(row));
    }
  }

  async function hydrateEvents(rows: SupabaseTaskEventRow[]): Promise<void> {
    for (const row of rows) {
      await applyEventLocally(rowToEvent(row));
    }
  }

  return {
    ensureModelLoaded,
    applyLocally,
    copyLocalTask,
    storePhotoBlobs,
    queueFailedRecord,
    localRecentTasks,
    localQueues,
    localEventsFor,
    findLocalTask,
    hydrateTasks,
    hydrateEvents,
  };
}
