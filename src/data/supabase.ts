import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import { createDefaultConnectivity, createDefaultOfflineStore, createOutboxQueue } from "./offline";
import { createSyncEngine } from "./sync";
import type { SyncBackend, SyncReplayContext, SyncReplayResult } from "./sync";
import { TASK_LIFECYCLE_MESSAGES } from "./task-validation";
import { createSupabaseAuth } from "./supabase-auth";
import type {
  SupabaseDataClient,
  SupabaseTaskEventRow,
  SupabaseTaskRow,
} from "./supabase-client";
import {
  TASK_PHOTO_BUCKET,
  completedPhotoPath,
  lifecycleRefusal,
  rowChangesForEvent,
  rowStatus,
  rowToEvent,
  rowToTask,
  taskPhotoPath,
  taskToInsertRow,
} from "./supabase-rows";
import { updateTaskRow } from "./supabase-task-rows";
import { createLocalModel } from "./supabase-local-model";
import { createSupabaseTaskTransitions } from "./supabase-task-transitions";
import { createSupabaseTasks } from "./supabase-tasks";
import { createSupabaseSchedules } from "./supabase-schedules";
import { createSupabaseZones } from "./supabase-zones";
import { createSupabaseOverlays } from "./supabase-overlays";
import { createSupabaseProposals } from "./supabase-proposals";
import { createSupabaseNotifications } from "./supabase-notifications";
import type {
  DataProviderConfig,
  GroundworkConnectivity,
  GroundworkCreateTaskOutboxPayload,
  GroundworkData,
  GroundworkLifecycleEventOutboxPayload,
  GroundworkOutboxBlobRef,
  GroundworkOutboxRecord,
  OfflineStore,
} from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";

/**
 * F-041 seam split (PROP-23): the supabase adapter's modules under src/data/ —
 * structural client slices (supabase-client.ts), row mapping + storage paths
 * (supabase-rows.ts), auth + accounts (supabase-auth.ts), the offline local
 * read model (supabase-local-model.ts), tasks-table row I/O
 * (supabase-task-rows.ts), capture + reads (supabase-tasks.ts), lifecycle
 * transitions (supabase-task-transitions.ts), and this composition root with
 * the sync backend. src/data/index.ts remains the only public surface; the
 * re-exports below keep the historical "./supabase" import paths (colocated
 * suites, sim-backend) working unchanged.
 */
export type {
  SupabaseAuthClient,
  SupabaseAuthSession,
  SupabaseDataClient,
  SupabaseTaskEventRow,
  SupabaseTaskEventsInsert,
  SupabaseTaskEventsSelectQuery,
  SupabaseTaskEventsTable,
  SupabaseTaskRow,
  SupabaseStorageBucket,
  SupabaseStorageClient,
  SupabaseTasksInsert,
  SupabaseTasksSelectQuery,
  SupabaseTasksTable,
  SupabaseTasksUpdate,
  SupabaseTasksUpdateQuery,
} from "./supabase-client";
export { completedPhotoPath, taskPhotoPath } from "./supabase-rows";

export interface SupabaseAdapterDeps {
  /** Injectable for tests; defaults to the real supabase-js createClient. */
  createClient?: (supabaseUrl: string, anonKey: string) => SupabaseDataClient;
  /** Injectable for tests; defaults to global fetch (F-003 edge calls). */
  fetchFn?: typeof fetch;
  /**
   * M4 (F-033): the durable offline store behind the outbox and the local
   * read model; defaults to IndexedDB (the in-memory implementation where
   * IndexedDB is absent, e.g. node tests — same seam abstraction).
   */
  offlineStore?: OfflineStore;
  /** M4 (F-033): injectable connectivity; defaults to navigator-based. */
  connectivity?: GroundworkConnectivity;
  /**
   * M4 (F-035): the sync backend behind the flush; defaults to the real
   * Supabase write paths above. Tests inject a wrapper (e.g. a refusing or
   * failing delegate) to exercise the flush's refusal/retry behavior.
   */
  syncBackend?: SyncBackend;
}

/**
 * Supabase-backed provider (F-002): email + password sign-in via
 * supabase-js Auth (design doc §7.12 — app-managed accounts, no Google
 * sign-in). Selected only when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
 * are both present — selection lives in src/data/index.ts, and the env
 * values stay outside the repo (secret-scan enforces).
 */
export function createSupabaseData(
  config: DataProviderConfig,
  deps: SupabaseAdapterDeps = {},
): GroundworkData {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error(
      "Supabase data provider selected without VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY",
    );
  }

  const createClient =
    deps.createClient ??
    ((url: string, anonKey: string) =>
      // The real supabase-js client satisfies this structural slice, but
      // comparing its full builder generics against it instantiates
      // excessively deep — cast at this single boundary instead.
      createSupabaseJsClient(url, anonKey) as unknown as SupabaseDataClient);
  const client = createClient(config.supabaseUrl, config.supabaseAnonKey);
  const fetchFn = deps.fetchFn ?? fetch;
  // Captured so narrowing survives into the closures below.
  const supabaseUrl = config.supabaseUrl;
  const supabaseAnonKey = config.supabaseAnonKey;

  /**
   * M4 offline machinery (F-033, §7.9): the durable outbox + local read
   * model. Writes apply locally and enqueue with client-minted ids; the
   * network is attempted only when connectivity is up (the existing call
   * sequences are untouched); offline reads serve the local model.
   */
  const offlineStore = deps.offlineStore ?? createDefaultOfflineStore();
  const connectivity = deps.connectivity ?? createDefaultConnectivity();
  const outbox = createOutboxQueue(offlineStore);
  const localModel = createLocalModel(offlineStore, outbox);

  /**
   * M4 sync engine (F-035, §7.9): replays the outbox through the real write
   * paths when connectivity returns, on app focus, and through the manual
   * retry hook (offline.flush). A successful replay applies its resolved
   * records to the local read model — queued-FAILED records (the online
   * path's failures) are not applied locally until the replay succeeds.
   */
  const syncBackend = deps.syncBackend ?? createSupabaseSyncBackend(client);
  const sync = createSyncEngine(offlineStore, outbox, syncBackend, connectivity, {
    applyLocal: (task, event) => localModel.applyLocally(task, event),
  });
  sync.start();

  const { accounts, auth, currentUser } = createSupabaseAuth({
    client,
    fetchFn,
    supabaseUrl,
    supabaseAnonKey,
  });
  const tasks: GroundworkData["tasks"] = {
    ...createSupabaseTasks({ client, connectivity, outbox, currentUser, localModel }),
    ...createSupabaseTaskTransitions({
      client,
      connectivity,
      outbox,
      currentUser,
      localModel,
    }),
  };
  const zones: GroundworkData["zones"] = createSupabaseZones({
    client,
    connectivity,
    currentUser,
  });
  const overlays: GroundworkData["overlays"] = createSupabaseOverlays({
    client,
    connectivity,
    currentUser,
  });
  /**
   * M6 (F-062, §8): schedules stay online-managed (the zones precedent) —
   * offline attempts refuse up front, nothing rides the outbox; generated
   * tasks materialize through the same createTask the capture path uses.
   * Hoisted so the proposals slice below can apply through the SAME
   * schedule seam methods (F-064 — no side door).
   */
  const schedules: GroundworkData["schedules"] = createSupabaseSchedules({
    client,
    connectivity,
    currentUser,
    createTask: (input) => tasks.createTask(input),
  });

  /**
   * M6 (F-064, §8): member proposals + PM decisions — online-managed like
   * schedules; approval applies through the schedules slice above (the
   * SAME F-062 seam methods, no side door).
   */
  const proposals: GroundworkData["proposals"] = createSupabaseProposals({
    client,
    connectivity,
    currentUser,
    schedules,
  });

  /**
   * M7 (F-074, §7.10): per-user notification preferences + web-push
   * subscriptions — owner-only rows (migration 0009's RLS), online-managed
   * like schedules/proposals; nothing here rides the outbox.
   */
  const notifications: GroundworkData["notifications"] =
    createSupabaseNotifications({
      client,
      connectivity,
      currentUser,
      fetchFn,
      supabaseUrl,
      supabaseAnonKey,
    });

  /**
   * The Supabase sync backend (F-035 deliverable 1): replays outbox records
   * through the real write paths — photo storage upload (upsert: the
   * deterministic paths make a re-upload after a partial apply idempotent),
   * task_events inserts, and tasks row updates. Dedupe is server-enforced
   * by the migrations' unique keys (tasks.id PK, task_events.id unique —
   * both client-minted, so no additive migration was needed): a unique
   * violation replays as already-applied (dedupe is success), an RLS
   * violation as refused (correct-forward — recorded, never retried), and
   * anything else as a transient failure (retried with backoff).
   */
  function createSupabaseSyncBackend(syncClient: SupabaseDataClient): SyncBackend {
    async function sessionEmail(): Promise<string | null> {
      const { data } = await syncClient.auth.getSession();
      return data.session?.user.email ?? null;
    }

    async function taskRowById(id: string): Promise<SupabaseTaskRow | null> {
      const { data, error } = await syncClient
        .from("tasks")
        .select()
        .eq("id", id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        throw new Error(`Could not read the task: ${error.message}`);
      }
      return (data ?? [])[0] ?? null;
    }

    async function eventRowById(id: string): Promise<SupabaseTaskEventRow | null> {
      const { data, error } = await syncClient
        .from("task_events")
        .select()
        .eq("id", id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        throw new Error(`Could not read the task event: ${error.message}`);
      }
      return (data ?? [])[0] ?? null;
    }

    /** Uploads one queued photo (bytes from the durable blob store) under
     * the deterministic path; the substituted storage path on success. */
    async function uploadQueuedPhoto(
      taskId: string,
      index: number,
      blobRef: GroundworkOutboxBlobRef,
      ctx: SyncReplayContext,
    ): Promise<{ ok: true; path: string } | { ok: false; message: string }> {
      const stored = await ctx.getBlob(blobRef.ref);
      if (stored === null) {
        return { ok: false, message: "Queued photo bytes are missing" };
      }
      const path = taskPhotoPath(taskId, index, blobRef.filename);
      const { error } = await syncClient.storage
        .from(TASK_PHOTO_BUCKET)
        .upload(path, stored.bytes, { contentType: blobRef.mime, upsert: true });
      return error === null
        ? { ok: true, path }
        : { ok: false, message: `Could not save the photo: ${error.message}` };
    }

    async function replayCreateTask(
      record: GroundworkOutboxRecord,
      payload: GroundworkCreateTaskOutboxPayload,
      ctx: SyncReplayContext,
    ): Promise<SyncReplayResult> {
      if ((await sessionEmail()) === null) {
        return { outcome: "failed", message: "Sign in to sync queued tasks" };
      }
      const existingEvent = await eventRowById(payload.createdEvent.id);
      const existingTask = await taskRowById(payload.task.id);
      if (existingTask !== null) {
        // Dedupe on the client-minted task id: repair a missing created
        // event, never rewrite the row (the server's state is authoritative).
        return {
          outcome: "already-applied",
          task: rowToTask(existingTask),
          event:
            existingEvent === null ? payload.createdEvent : rowToEvent(existingEvent),
        };
      }
      const blobRefs = record.blobRefs ?? [];
      const photoRefs: string[] = [];
      for (const [index, blobRef] of blobRefs.entries()) {
        const uploaded = await uploadQueuedPhoto(payload.task.id, index, blobRef, ctx);
        if (!uploaded.ok) return { outcome: "failed", message: uploaded.message };
        photoRefs.push(uploaded.path);
      }
      const task =
        blobRefs.length > 0 ? { ...payload.task, photoRefs } : payload.task;
      const { error } = await syncClient.from("tasks").insert(taskToInsertRow(task));
      if (error !== null) {
        if (error.code === "42501") {
          return {
            outcome: "refused",
            message: `The server refused the task: ${error.message}`,
          };
        }
        if (error.code !== "23505") {
          return {
            outcome: "failed",
            message: `Could not save the task: ${error.message}`,
          };
        }
        // Lost a race (another attempt inserted it between the read and the
        // write) — the dedupe contract, treated as already-applied.
        const raced = await taskRowById(payload.task.id);
        if (raced === null) {
          return {
            outcome: "failed",
            message: `Could not save the task: ${error.message}`,
          };
        }
        return {
          outcome: "already-applied",
          task: rowToTask(raced),
          event:
            existingEvent === null ? payload.createdEvent : rowToEvent(existingEvent),
        };
      }
      // Event-first ordering (§7.5, F-021): the created event must land; a
      // failure leaves the record failed — the next pass's dedupe branch
      // (task exists) repairs the pair.
      const { error: eventError } = await syncClient.from("task_events").insert({
        id: payload.createdEvent.id,
        task_id: payload.createdEvent.taskId,
        village_key: DEFAULT_VILLAGE_KEY,
        type: payload.createdEvent.type,
        actor_id: payload.createdEvent.actorId,
        at: payload.createdEvent.at,
        payload: payload.createdEvent.payload,
      });
      if (eventError !== null) {
        if (eventError.code === "23505") {
          return { outcome: "applied", task, event: payload.createdEvent };
        }
        if (eventError.code === "42501") {
          return {
            outcome: "refused",
            message: `The server refused the task event: ${eventError.message}`,
          };
        }
        return {
          outcome: "failed",
          message: `Could not save the task event: ${eventError.message}`,
        };
      }
      return { outcome: "applied", task, event: payload.createdEvent };
    }

    async function replayLifecycleEvent(
      record: GroundworkOutboxRecord,
      payload: GroundworkLifecycleEventOutboxPayload,
      ctx: SyncReplayContext,
    ): Promise<SyncReplayResult> {
      if ((await sessionEmail()) === null) {
        return { outcome: "failed", message: "Sign in to sync queued tasks" };
      }
      const existingEvent = await eventRowById(payload.event.id);
      if (existingEvent !== null) {
        // Dedupe on the client-minted event id: the event is applied (never
        // re-inserted — the append-only history is the record, §7.5/§7.17).
        // But the row's effect may still be PENDING server-side: a prior
        // pass can land the event and lose the tasks-row update to a
        // transient error (the online path queues the event the same way,
        // F-033), so this branch is also the repair — re-issue the row
        // changes while the server still permits the transition. The
        // refusal check bounds the rewind hazard: once the row has moved
        // past this event's precondition, re-applying the effect could
        // rewind it, so the branch only reports the server's state then
        // (§7.17 — a divergence stays visible, never rewritten).
        const row = await taskRowById(payload.event.taskId);
        if (row === null) {
          return {
            outcome: "already-applied",
            event: rowToEvent(existingEvent),
          };
        }
        if (lifecycleRefusal(payload.event.type, rowStatus(row)) === null) {
          const changes = rowChangesForEvent(payload.event);
          const updated = await updateTaskRow(syncClient, row.id, changes);
          if (!updated.ok) {
            // The row update is still failing — transient; the record
            // retries and this branch repairs again on the next pass.
            return { outcome: "failed", message: updated.message };
          }
          return {
            outcome: "already-applied",
            event: rowToEvent(existingEvent),
            task: rowToTask({ ...row, ...changes }),
          };
        }
        return {
          outcome: "already-applied",
          event: rowToEvent(existingEvent),
          task: rowToTask(row),
        };
      }
      const row = await taskRowById(payload.event.taskId);
      if (row === null) {
        return {
          outcome: "refused",
          message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
        };
      }
      const status = rowStatus(row);
      const refusal = lifecycleRefusal(payload.event.type, status);
      if (refusal !== null) {
        return { outcome: "refused", message: refusal };
      }
      // Completion photos upload before the event (an event never points
      // at a missing object, F-007's rule) with the done/ paths.
      const blobRefs = record.blobRefs ?? [];
      let event = payload.event;
      if (blobRefs.length > 0) {
        const photoRefs = [...(event.payload.photoRefs ?? [])];
        for (const [index, blobRef] of blobRefs.entries()) {
          const stored = await ctx.getBlob(blobRef.ref);
          if (stored === null) {
            return { outcome: "failed", message: "Queued photo bytes are missing" };
          }
          const path = completedPhotoPath(payload.event.taskId, index, blobRef.filename);
          const { error } = await syncClient.storage
            .from(TASK_PHOTO_BUCKET)
            .upload(path, stored.bytes, { contentType: blobRef.mime, upsert: true });
          if (error !== null) {
            return {
              outcome: "failed",
              message: `Could not save the photo: ${error.message}`,
            };
          }
          photoRefs[index] = path;
        }
        event = { ...event, payload: { ...event.payload, photoRefs } };
      }
      const { error: insertError } = await syncClient.from("task_events").insert({
        id: event.id,
        task_id: event.taskId,
        village_key: DEFAULT_VILLAGE_KEY,
        type: event.type,
        actor_id: event.actorId,
        at: event.at,
        payload: event.payload,
      });
      if (insertError !== null) {
        if (insertError.code === "23505") {
          const raced = await taskRowById(payload.event.taskId);
          return {
            outcome: "already-applied",
            event,
            ...(raced === null ? {} : { task: rowToTask(raced) }),
          };
        }
        if (insertError.code === "42501") {
          return {
            outcome: "refused",
            message: `The server refused the task event: ${insertError.message}`,
          };
        }
        return {
          outcome: "failed",
          message: `Could not save the task event: ${insertError.message}`,
        };
      }
      const changes = rowChangesForEvent(event);
      const { error: updateError } = await syncClient
        .from("tasks")
        .update(changes)
        .eq("id", payload.event.taskId)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (updateError !== null) {
        // The event landed (never lost, §7.5) and the row update failed
        // (transient): the record stays failed and the next pass's dedupe
        // branch REPAIRS the row (re-issues the row changes while the
        // transition is still pending) — the divergence never strands
        // server-side (§7.17).
        return {
          outcome: "failed",
          message: `Could not update the task: ${updateError.message}`,
        };
      }
      return {
        outcome: "applied",
        task: rowToTask({ ...row, ...changes }),
        event,
      };
    }

    return {
      async replay(record, ctx): Promise<SyncReplayResult> {
        try {
          if (record.kind === "create-task" && "task" in record.payload) {
            return await replayCreateTask(record, record.payload, ctx);
          }
          if (record.kind === "lifecycle-event" && "event" in record.payload) {
            return await replayLifecycleEvent(record, record.payload, ctx);
          }
          // No F-033 flow enqueues photo-attach records (photos ride their
          // owning mutation as blobRefs); recorded, never retried.
          return {
            outcome: "refused",
            message: "photo-attach records have no replay flow",
          };
        } catch (error) {
          // Selects and other thrown transport errors are transient.
          return {
            outcome: "failed",
            message:
              error instanceof Error
                ? error.message
                : "The sync backend is unavailable",
          };
        }
      },
    };
  }

  return {
    accounts,
    tasks,
    zones,
    overlays,
    schedules,
    proposals,
    auth,

    /**
     * M7 (F-074, §7.10): per-user notification preferences + web-push
     * subscriptions — owner-only rows (migration 0009's RLS), online-managed
     * like schedules/proposals; nothing here rides the outbox.
     */
    notifications,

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
