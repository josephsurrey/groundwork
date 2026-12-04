import type { OutboxQueue } from "./offline";
import {
  TASK_LIFECYCLE_MESSAGES,
  normalizeIdentity,
  validateNewTask,
} from "./task-validation";
import type {
  GroundworkConnectivity,
  GroundworkCreateTaskResult,
  GroundworkListQueuesResult,
  GroundworkListRecentTasksResult,
  GroundworkListTaskEventsResult,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskQueueFilter,
  GroundworkTasks,
  GroundworkUser,
} from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { SupabaseDataClient } from "./supabase-client";
import { signedOut } from "./supabase-client";
import {
  TASK_PHOTO_BUCKET,
  newEventId,
  newTaskId,
  rowToEvent,
  rowToTask,
  taskPhotoPath,
} from "./supabase-rows";
import { readTaskRow } from "./supabase-task-rows";
import type { SupabaseLocalModel } from "./supabase-local-model";

/**
 * The capture + read seam's dependencies: the client the online writes and
 * reads go through, connectivity (the offline/online branch), the outbox
 * the records enqueue to, the signed-in-user reader, and the local read
 * model the offline paths serve and successful reads hydrate (F-033).
 */
export interface SupabaseTasksDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  outbox: OutboxQueue;
  currentUser(): Promise<GroundworkUser | null>;
  localModel: SupabaseLocalModel;
}

/**
 * Task capture (F-007) and the read paths: recent tasks, the §7.3 queues
 * (F-021), and the append-only event history (F-021). Online writes go
 * event-first / photos-first per §7.4/§7.5; offline reads serve the local
 * read model and successful online reads hydrate it (§7.9, F-033).
 */
export function createSupabaseTasks(
  deps: SupabaseTasksDeps,
): Pick<
  GroundworkTasks,
  "createTask" | "listRecentTasks" | "listQueues" | "listTaskEvents"
> {
  const { client, connectivity, outbox, currentUser, localModel } = deps;
  const {
    applyLocally,
    ensureModelLoaded,
    findLocalTask,
    hydrateEvents,
    hydrateTasks,
    localEventsFor,
    localQueues,
    localRecentTasks,
    queueFailedRecord,
    storePhotoBlobs,
  } = localModel;

  return {
    async createTask(input): Promise<GroundworkCreateTaskResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) {
        return signedOut("Sign in to capture tasks");
      }
      const validated = validateNewTask(input);
      if (!validated.ok) {
        return {
          ok: false,
          reason: "invalid-input",
          message: validated.message,
        };
      }
      const value = validated.value;
      const id = newTaskId();
      const createdAt = new Date().toISOString();
      const actorId = normalizeIdentity(user.email);
      /**
       * The ids are minted once, up front (F-033 deliverable 2): every path
       * — the local read model, the outbox record, and a queued retry after
       * a failed network attempt — reuses them, so replay (F-035) inserts
       * the same ids the original attempt used (idempotent; the additive
       * unique keys are F-035's migration concern).
       */
      const createdEvent: GroundworkTaskEvent = {
        id: newEventId(),
        taskId: id,
        type: "created",
        actorId,
        at: new Date().toISOString(),
        // F-048: a capture with a zone records the initial reference in the
        // created event's payload — history's zone baseline. F-062: a
        // GENERATED task's created event carries its provenance.
        payload: {
          description: value.description,
          ...(value.zoneId === undefined ? {} : { zoneId: value.zoneId }),
          ...(value.scheduleId === undefined ? {} : { scheduleId: value.scheduleId }),
          ...(value.generationRunId === undefined
            ? {}
            : { generationRunId: value.generationRunId }),
          ...(value.scheduledFor === undefined
            ? {}
            : { scheduledFor: value.scheduledFor }),
        },
      };
      const buildTask = (photoRefs: string[]): GroundworkTask => ({
        id,
        villageKey: DEFAULT_VILLAGE_KEY,
        description: value.description,
        photoRefs,
        location: value.location,
        status: "new",
        resident: value.resident,
        zoneId: value.zoneId,
        // F-062: a GENERATED task starts with the schedule's routing tags
        // and provenance (captures leave these absent, F-021).
        team: value.team,
        specialtyTags: value.specialtyTags,
        scheduleId: value.scheduleId,
        generationRunId: value.generationRunId,
        scheduledFor: value.scheduledFor,
        createdBy: actorId,
        createdAt,
      });

      if (!connectivity.online) {
        // §7.9 (F-033): offline capture applies locally and queues; the
        // network is never attempted. Photo bytes land in the durable blob
        // store and the payload's photoRefs point at the blob refs until
        // replay (F-035) substitutes the uploaded storage paths.
        const { refs, blobRefs } = await storePhotoBlobs(value.photos);
        const task = buildTask(refs);
        await applyLocally(task, createdEvent);
        await outbox.enqueue({
          kind: "create-task",
          payload: { task, createdEvent },
          ...(blobRefs.length > 0 ? { blobRefs } : {}),
        });
        return { ok: true, task };
      }

      // Photos upload before the row insert: a task row never points at a
      // missing object. A rejected insert may orphan uploaded objects —
      // acceptable, storage objects without a task row are inert.
      const photoRefs: string[] = [];
      for (const [index, photo] of value.photos.entries()) {
        const path = taskPhotoPath(id, index, photo.filename);
        const { error } = await client.storage
          .from(TASK_PHOTO_BUCKET)
          .upload(path, photo.bytes, { contentType: photo.mime });
        if (error !== null) {
          return await queueFailedCreateTask(
            `Could not save the photo: ${error.message}`,
          );
        }
        photoRefs.push(path);
      }
      const { error } = await client.from("tasks").insert({
        id,
        village_key: DEFAULT_VILLAGE_KEY,
        description: value.description,
        photo_refs: photoRefs,
        location_source: value.location.source,
        location_lat: value.location.lat ?? null,
        location_lon: value.location.lon ?? null,
        location_accuracy_m: value.location.accuracyM ?? null,
        location_note: value.location.note ?? null,
        status: "new",
        // Capture never tags or owns a task (F-021: the PM corrects tags
        // post-capture, D3; claims start from "new") — a GENERATED task
        // arrives pre-tagged from its schedule (F-062).
        team: value.team ?? null,
        specialty_tags: value.specialtyTags ?? [],
        owner_id: null,
        zone_id: value.zoneId ?? null,
        schedule_id: value.scheduleId ?? null,
        generation_run_id: value.generationRunId ?? null,
        scheduled_for: value.scheduledFor ?? null,
        resident_unit: value.resident?.unit ?? null,
        resident_lumin_ref: value.resident?.luminRef ?? null,
        resident_requester_name: value.resident?.requesterName ?? null,
        created_by: actorId,
        created_at: createdAt,
      });
      if (error !== null) {
        return await queueFailedCreateTask(
          `Could not save the task: ${error.message}`,
        );
      }
      // §7.4: creation is recorded like every later transition (F-021).
      // The row is already saved, so a failed event insert is reported as
      // unavailable rather than silently dropped — the created event is
      // queued failed (below) so the flush (F-035) completes the pair.
      const { error: eventError } = await client.from("task_events").insert({
        id: createdEvent.id,
        task_id: createdEvent.taskId,
        village_key: DEFAULT_VILLAGE_KEY,
        type: createdEvent.type,
        actor_id: createdEvent.actorId,
        at: createdEvent.at,
        payload: createdEvent.payload,
      });
      if (eventError !== null) {
        return await queueFailedCreateTask(
          `Could not save the task event: ${eventError.message}`,
        );
      }
      // §7.9 (F-033): optimistic local apply, then the synced outbox record
      // (the network write already succeeded).
      const task = buildTask(photoRefs);
      await applyLocally(task, createdEvent);
      const record = await outbox.enqueue({
        kind: "create-task",
        payload: { task, createdEvent },
      });
      await outbox.markSynced(record.id);
      return { ok: true, task };

      /** Queues a failed network write and reports it unavailable (the
       * pre-M4 contract): photo bytes land in the blob store and the record
       * carries blob refs as the payload's photoRefs, ready for replay. */
      async function queueFailedCreateTask(
        message: string,
      ): Promise<GroundworkCreateTaskResult> {
        const { refs, blobRefs } = await storePhotoBlobs(value.photos);
        const failure = await queueFailedRecord(
          { kind: "create-task", payload: { task: buildTask(refs), createdEvent } },
          message,
          blobRefs,
        );
        return failure;
      }
    },

    async listRecentTasks(limit): Promise<GroundworkListRecentTasksResult> {
      await ensureModelLoaded();
      const { data } = await client.auth.getSession();
      if (data.session === null) {
        return signedOut("Sign in to see recent tasks");
      }
      const bounded = Number.isFinite(limit)
        ? Math.max(0, Math.floor(limit))
        : 0;
      if (!connectivity.online) {
        // §7.9 (F-033): offline reads serve the local read model.
        return { ok: true, tasks: localRecentTasks(bounded) };
      }
      const { data: rows, error } = await client
        .from("tasks")
        .select()
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .order("created_at", { ascending: false })
        .limit(bounded);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not load tasks: ${error.message}`,
        };
      }
      // F-033: hydrate the local read model from the successful read so a
      // later offline read sees the same tasks.
      await hydrateTasks(rows ?? []);
      return { ok: true, tasks: (rows ?? []).map(rowToTask) };
    },

    /**
     * §7.3 queues (F-021): oldest-unfinished-first straight from the query
     * (created_at ascending, D4); done excluded by default, and team/
     * specialty filters applied client-side — one village's tasks are small
     * enough (§7.15 phase 1), and it keeps the builder mock deterministic.
     */
    async listQueues(
      filter = {} as GroundworkTaskQueueFilter,
    ): Promise<GroundworkListQueuesResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) {
        return signedOut("Sign in to see the queues");
      }
      if (!connectivity.online) {
        // §7.9 (F-033): offline reads serve the local read model (same
        // ordering and filter semantics as the online query, D4).
        return { ok: true, tasks: localQueues(filter) };
      }
      const { data: rows, error } = await client
        .from("tasks")
        .select()
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .order("created_at", { ascending: true });
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not load tasks: ${error.message}`,
        };
      }
      const includeDone = filter.includeDone === true;
      const queues = (rows ?? [])
        .map(rowToTask)
        .filter((task) => includeDone || task.status !== "done")
        .filter((task) => {
          if (filter.team === undefined) return true;
          if (filter.team === "untagged") return task.team === undefined;
          return task.team === filter.team;
        })
        .filter((task) =>
          filter.specialtyTag === undefined
            ? true
            : (task.specialtyTags ?? []).includes(filter.specialtyTag),
        );
      // F-033: hydrate the local read model from the successful read so a
      // later offline read sees the same tasks.
      await hydrateTasks(rows ?? []);
      return { ok: true, tasks: queues };
    },

    /** §7.4 event history, oldest → newest (F-021). */
    async listTaskEvents(id): Promise<GroundworkListTaskEventsResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see task history");
      if (!connectivity.online) {
        // §7.9 (F-033): offline reads serve the local read model.
        const local = findLocalTask(id);
        if (local === undefined) {
          return {
            ok: false,
            reason: "not-found",
            message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
          };
        }
        return { ok: true, events: localEventsFor(local.id) };
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      const { data: rows, error } = await client
        .from("task_events")
        .select()
        .eq("task_id", task.row.id)
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .order("seq", { ascending: true });
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not load the task history: ${error.message}`,
        };
      }
      // F-033: hydrate the local read model from the successful read.
      await hydrateEvents(rows ?? []);
      return { ok: true, events: (rows ?? []).map(rowToEvent) };
    },
  };
}
