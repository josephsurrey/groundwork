import type { OutboxQueue } from "./offline";
import { GROUNDWORK_TASK_TEAMS } from "./types";
import {
  TASK_LIFECYCLE_MESSAGES,
  TASK_OWNER_PERMISSION_MESSAGES,
  normalizeIdentity,
  taskTransitionRefusal,
  validateCompleteTask,
  validateTaskTags,
  validateTaskZoneId,
} from "./task-validation";
import type {
  GroundworkCompleteTaskInput,
  GroundworkConnectivity,
  GroundworkOutboxBlobRef,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskTagUpdate,
  GroundworkTaskTransitionResult,
  GroundworkTasks,
  GroundworkUser,
} from "./types";
import type {
  SupabaseDataClient,
  SupabaseTasksUpdate,
} from "./supabase-client";
import { signedOut } from "./supabase-client";
import {
  TASK_PHOTO_BUCKET,
  buildLifecycleEvent,
  completedPhotoPath,
  rowStatus,
  rowToTask,
} from "./supabase-rows";
import { insertTaskEvent, readTaskRow, updateTaskRow } from "./supabase-task-rows";
import type { SupabaseLocalModel } from "./supabase-local-model";

/**
 * The lifecycle-mutation seam's dependencies: the client the online writes
 * go through, connectivity (the offline/online branch), the outbox the
 * pending record enqueues to, the signed-in-user reader (every mutation is
 * permission-checked), and the local read model the offline paths serve.
 */
export interface SupabaseTaskTransitionsDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  outbox: OutboxQueue;
  currentUser(): Promise<GroundworkUser | null>;
  localModel: SupabaseLocalModel;
}

/**
 * The five task lifecycle mutations (§7.3, §7.5, F-021): claim (any staff,
 * only from "new"), assign (PM-only), release (owner or PM), complete
 * (owner or PM, only from "assigned"), and tag correction (PM-only, any
 * stage). Each branch: signed-out refusal, permission check, the offline
 * transition (§7.9) or the online event-first write pair, then the
 * optimistic local apply and the synced outbox record (§7.9, F-033).
 */
export function createSupabaseTaskTransitions(
  deps: SupabaseTaskTransitionsDeps,
): Pick<
  GroundworkTasks,
  | "claimTask"
  | "assignTask"
  | "releaseTask"
  | "completeTask"
  | "updateTaskTags"
  | "updateTaskZone"
> {
  const { client, connectivity, outbox, currentUser, localModel } = deps;
  const {
    applyLocally,
    copyLocalTask,
    ensureModelLoaded,
    findLocalTask,
    queueFailedRecord,
    storePhotoBlobs,
  } = localModel;

  const invalidInput = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

  /**
   * The online transition tail (§7.9, F-033): event insert first, then the
   * row update; a refusal queues for retry, success applies + marks synced.
   */
  async function commitOnlineTransition(
    id: string,
    event: GroundworkTaskEvent,
    taskAfter: GroundworkTask,
    changes: SupabaseTasksUpdate,
  ): Promise<GroundworkTaskTransitionResult> {
    const inserted = await insertTaskEvent(client, event);
    if (!inserted.ok) {
      return await queueFailedRecord(
        { kind: "lifecycle-event", payload: { event, taskAfter } },
        inserted.message,
      );
    }
    const updated = await updateTaskRow(client, id, changes);
    if (!updated.ok) {
      return await queueFailedRecord(
        { kind: "lifecycle-event", payload: { event, taskAfter } },
        updated.message,
      );
    }
    // §7.9 (F-033): optimistic local apply, then the synced outbox record.
    await applyLocally(taskAfter, event);
    const record = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: { event, taskAfter },
    });
    await outbox.markSynced(record.id);
    return { ok: true, task: taskAfter };
  }

  /**
   * §7.9 (F-033): offline transitions apply to the local read model and
   * queue; the network is never attempted. The rules mirror the online
   * path's checks exactly (status legality, permissions, validation) so an
   * offline decision matches what the server would decide; a task the local
   * model has never seen refuses with not-found — the model only knows what
   * it has read (hydration, F-033) or applied (optimistic capture).
   */
  async function applyOfflineTransition(
    id: string,
    kind: "claim" | "assign" | "release" | "complete" | "tags" | "zone",
    argument: string | null | GroundworkCompleteTaskInput | GroundworkTaskTagUpdate | undefined,
    actor: GroundworkUser,
  ): Promise<GroundworkTaskTransitionResult> {
    const task = findLocalTask(id);
    if (task === undefined) {
      return {
        ok: false,
        reason: "not-found",
        message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
      };
    }
    switch (kind) {
      case "claim": {
        if (task.status !== "new") {
          return invalidInput(taskTransitionRefusal("claim", task.status));
        }
        // F-025: the session identity is stored canonical (trim + lowercase).
        const ownerId = normalizeIdentity(actor.email);
        task.status = "assigned";
        task.ownerId = ownerId;
        return commitOfflineTransition(
          task,
          buildLifecycleEvent({
            taskId: task.id,
            type: "claimed",
            actorId: ownerId,
            payload: { ownerId },
          }),
        );
      }
      case "assign": {
        const assignee =
          typeof argument === "string" ? normalizeIdentity(argument) : "";
        if (assignee.length === 0) {
          return invalidInput(TASK_LIFECYCLE_MESSAGES.assignNeedsPerson);
        }
        if (task.status === "done") {
          return invalidInput(taskTransitionRefusal("assign", "done"));
        }
        task.status = "assigned";
        task.ownerId = assignee;
        return commitOfflineTransition(
          task,
          buildLifecycleEvent({
            taskId: task.id,
            type: "assigned",
            actorId: normalizeIdentity(actor.email),
            payload: { ownerId: assignee },
          }),
        );
      }
      case "release": {
        if (task.status !== "assigned") {
          return invalidInput(taskTransitionRefusal("release", task.status));
        }
        const isOwner = task.ownerId === normalizeIdentity(actor.email);
        if (!isOwner && actor.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_OWNER_PERMISSION_MESSAGES.release,
          };
        }
        const previousOwnerId = task.ownerId ?? "";
        task.status = "new";
        task.ownerId = undefined;
        return commitOfflineTransition(
          task,
          buildLifecycleEvent({
            taskId: task.id,
            type: "released",
            actorId: normalizeIdentity(actor.email),
            payload: { previousOwnerId },
          }),
        );
      }
      case "complete": {
        if (task.status !== "assigned") {
          return invalidInput(taskTransitionRefusal("complete", task.status));
        }
        const isOwner = task.ownerId === normalizeIdentity(actor.email);
        if (!isOwner && actor.role !== "property-manager") {
          return {
            ok: false,
            reason: "unauthorized",
            message: TASK_OWNER_PERMISSION_MESSAGES.complete,
          };
        }
        const validated = validateCompleteTask(
          (argument ?? {}) as GroundworkCompleteTaskInput,
        );
        if (!validated.ok) return invalidInput(validated.message);
        const { refs, blobRefs } = await storePhotoBlobs(validated.value.photos);
        const payload: GroundworkTaskEventPayload = { photoRefs: refs };
        if (validated.value.note !== undefined) {
          payload.note = validated.value.note;
        }
        task.status = "done";
        return commitOfflineTransition(
          task,
          buildLifecycleEvent({
            taskId: task.id,
            type: "completed",
            actorId: normalizeIdentity(actor.email),
            payload,
          }),
          blobRefs,
        );
      }
      case "tags": {
        const validated = validateTaskTags(
          (argument ?? {}) as GroundworkTaskTagUpdate,
        );
        if (!validated.ok) return invalidInput(validated.message);
        if (validated.value.team !== undefined) {
          task.team =
            validated.value.team === null ? undefined : validated.value.team;
        }
        if (validated.value.specialtyTags !== undefined) {
          task.specialtyTags =
            validated.value.specialtyTags.length > 0
              ? validated.value.specialtyTags
              : undefined;
        }
        return commitOfflineTransition(
          task,
          buildLifecycleEvent({
            taskId: task.id,
            type: "tagged",
            actorId: normalizeIdentity(actor.email),
            payload: {
              team: task.team ?? null,
              specialtyTags: task.specialtyTags ?? [],
            },
          }),
        );
      }
      case "zone": {
        // F-048: the same shape check the online path applies.
        const validated = validateTaskZoneId((argument ?? null) as string | null);
        if (!validated.ok) return invalidInput(validated.message);
        task.zoneId = validated.value;
        return commitOfflineTransition(
          task,
          buildLifecycleEvent({
            taskId: task.id,
            type: "zoned",
            actorId: normalizeIdentity(actor.email),
            payload: { zoneId: task.zoneId ?? null },
          }),
        );
      }
    }
  }

  /**
   * Optimistic local apply + the pending outbox record for one offline
   * transition (§7.9, F-033). The dispatcher mutates the local model's task
   * object before committing; copies go into the record and the result.
   */
  async function commitOfflineTransition(
    task: GroundworkTask,
    event: GroundworkTaskEvent,
    blobRefs: GroundworkOutboxBlobRef[] = [],
  ): Promise<GroundworkTaskTransitionResult> {
    await applyLocally(task, event);
    await outbox.enqueue({
      kind: "lifecycle-event",
      payload: { event, taskAfter: copyLocalTask(task) },
      ...(blobRefs.length > 0 ? { blobRefs } : {}),
    });
    return { ok: true, task: copyLocalTask(task) };
  }

  return {
    /** §7.3 claim: any signed-in staff, only from "new" (F-021). */
    async claimTask(id): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to claim tasks");
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "claim", undefined, user);
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      if (task.row.status !== "new") {
        return {
          ok: false,
          reason: "invalid-input",
          message: taskTransitionRefusal("claim", rowStatus(task.row)),
        };
      }
      // F-025: the session identity is stored canonical (trim + lowercase),
      // matching the account email on the data seam.
      const ownerId = normalizeIdentity(user.email);
      const taskAfter = rowToTask({
        ...task.row,
        status: "assigned",
        owner_id: ownerId,
      });
      const event = buildLifecycleEvent({
        taskId: task.row.id,
        type: "claimed",
        actorId: ownerId,
        payload: { ownerId },
      });
      const inserted = await insertTaskEvent(client, event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(client, task.row.id, {
        status: "assigned",
        owner_id: ownerId,
      });
      if (!updated.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          updated.message,
        );
      }
      // §7.9 (F-033): optimistic local apply, then the synced outbox record.
      await applyLocally(taskAfter, event);
      const record = await outbox.enqueue({
        kind: "lifecycle-event",
        payload: { event, taskAfter },
      });
      await outbox.markSynced(record.id);
      return { ok: true, task: taskAfter };
    },

    /** §7.3 assign: PM-only, from "new" or a re-assign (F-021). The target
     * staff member is picked from listAccounts in the UI (F-022/F-023);
     * the seam validates the id shape only — existence is not verifiable
     * client-side against auth.users. */
    async assignTask(id, userId): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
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
        return {
          ok: false,
          reason: "invalid-input",
          message: TASK_LIFECYCLE_MESSAGES.assignNeedsPerson,
        };
      }
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "assign", assignee, user);
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      if (rowStatus(task.row) === "done") {
        return {
          ok: false,
          reason: "invalid-input",
          message: taskTransitionRefusal("assign", "done"),
        };
      }
      const taskAfter = rowToTask({
        ...task.row,
        status: "assigned",
        owner_id: assignee,
      });
      const event = buildLifecycleEvent({
        taskId: task.row.id,
        type: "assigned",
        actorId: normalizeIdentity(user.email),
        payload: { ownerId: assignee },
      });
      const inserted = await insertTaskEvent(client, event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(client, task.row.id, {
        status: "assigned",
        owner_id: assignee,
      });
      if (!updated.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          updated.message,
        );
      }
      // §7.9 (F-033): optimistic local apply, then the synced outbox record.
      await applyLocally(taskAfter, event);
      const record = await outbox.enqueue({
        kind: "lifecycle-event",
        payload: { event, taskAfter },
      });
      await outbox.markSynced(record.id);
      return { ok: true, task: taskAfter };
    },

    /** D3 release: current owner or PM returns the task to "new". */
    async releaseTask(id): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to release tasks");
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "release", undefined, user);
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      const status = rowStatus(task.row);
      if (status !== "assigned") {
        return {
          ok: false,
          reason: "invalid-input",
          message: taskTransitionRefusal("release", status),
        };
      }
      // F-025: the stored owner is canonical, so the comparison is too — a
      // verbatim mixed-case session would be locked out of its own task.
      const isOwner =
        task.row.owner_id !== null &&
        task.row.owner_id === normalizeIdentity(user.email);
      if (!isOwner && user.role !== "property-manager") {
        return {
          ok: false,
          reason: "unauthorized",
          message: TASK_OWNER_PERMISSION_MESSAGES.release,
        };
      }
      const previousOwnerId = task.row.owner_id ?? "";
      const taskAfter = rowToTask({ ...task.row, status: "new", owner_id: null });
      const event = buildLifecycleEvent({
        taskId: task.row.id,
        type: "released",
        actorId: normalizeIdentity(user.email),
        payload: { previousOwnerId },
      });
      const inserted = await insertTaskEvent(client, event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(client, task.row.id, {
        status: "new",
        owner_id: null,
      });
      if (!updated.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          updated.message,
        );
      }
      // §7.9 (F-033): optimistic local apply, then the synced outbox record.
      await applyLocally(taskAfter, event);
      const record = await outbox.enqueue({
        kind: "lifecycle-event",
        payload: { event, taskAfter },
      });
      await outbox.markSynced(record.id);
      return { ok: true, task: taskAfter };
    },

    /** §7.5/D2 completion: owner or PM, only from "assigned" (F-021). */
    async completeTask(
      id,
      input = {} as GroundworkCompleteTaskInput,
    ): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to complete tasks");
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "complete", input, user);
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      const status = rowStatus(task.row);
      if (status !== "assigned") {
        return {
          ok: false,
          reason: "invalid-input",
          message: taskTransitionRefusal("complete", status),
        };
      }
      // F-025: the stored owner is canonical, so the comparison is too — a
      // verbatim mixed-case session would be locked out of its own task.
      const isOwner =
        task.row.owner_id !== null &&
        task.row.owner_id === normalizeIdentity(user.email);
      if (!isOwner && user.role !== "property-manager") {
        return {
          ok: false,
          reason: "unauthorized",
          message: TASK_OWNER_PERMISSION_MESSAGES.complete,
        };
      }
      const validated = validateCompleteTask(input);
      if (!validated.ok) {
        return {
          ok: false,
          reason: "invalid-input",
          message: validated.message,
        };
      }
      /** The completed event's payload: refs plus the optional note (§7.5). */
      const completedPayload = (
        photoRefs: string[],
      ): GroundworkTaskEventPayload => {
        const payload: GroundworkTaskEventPayload = { photoRefs };
        if (validated.value.note !== undefined) {
          payload.note = validated.value.note;
        }
        return payload;
      };
      // Completion photos upload before the event: an event never points at
      // a missing object (same rule as capture photos, F-007).
      const photoRefs: string[] = [];
      for (const [index, photo] of validated.value.photos.entries()) {
        const path = completedPhotoPath(task.row.id, index, photo.filename);
        const { error } = await client.storage
          .from(TASK_PHOTO_BUCKET)
          .upload(path, photo.bytes, { contentType: photo.mime });
        if (error !== null) {
          // F-033: the completion queues failed — all photo bytes land in
          // the durable blob store (the flush, F-035, re-uploads them; the
          // deterministic paths make the re-upload idempotent) and the
          // payload's photoRefs point at the blob refs.
          const { refs, blobRefs } = await storePhotoBlobs(
            validated.value.photos,
          );
          return await queueFailedRecord(
            {
              kind: "lifecycle-event",
              payload: {
                event: buildLifecycleEvent({
                  taskId: task.row.id,
                  type: "completed",
                  actorId: normalizeIdentity(user.email),
                  payload: completedPayload(refs),
                }),
                taskAfter: rowToTask({ ...task.row, status: "done" }),
              },
            },
            `Could not save the photo: ${error.message}`,
            blobRefs,
          );
        }
        photoRefs.push(path);
      }
      const taskAfter = rowToTask({ ...task.row, status: "done" });
      const event = buildLifecycleEvent({
        taskId: task.row.id,
        type: "completed",
        actorId: normalizeIdentity(user.email),
        payload: completedPayload(photoRefs),
      });
      return commitOnlineTransition(task.row.id, event, taskAfter, {
        status: "done",
      });
    },

    /** D3 tag correction: PM-only, any lifecycle stage (§7.17). */
    async updateTaskTags(
      id,
      update,
    ): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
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
        return {
          ok: false,
          reason: "invalid-input",
          message: validated.message,
        };
      }
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "tags", update, user);
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      const team =
        validated.value.team !== undefined
          ? validated.value.team
          : (GROUNDWORK_TASK_TEAMS.find(
              (candidate) => candidate === task.row.team,
            ) ?? null);
      const specialtyTags =
        validated.value.specialtyTags !== undefined
          ? validated.value.specialtyTags
          : (task.row.specialty_tags ?? []);
      const taskAfter = rowToTask({
        ...task.row,
        team,
        specialty_tags: specialtyTags,
      });
      const event = buildLifecycleEvent({
        taskId: task.row.id,
        type: "tagged",
        actorId: normalizeIdentity(user.email),
        payload: { team, specialtyTags },
      });
      return commitOnlineTransition(task.row.id, event, taskAfter, {
        team,
        specialty_tags: specialtyTags,
      });
    },

    /** F-048 zone correction: PM-only, any stage (§7.17); shape-only
     * validation — existence is the server FK's job (0006). */
    async updateTaskZone(id, zoneId): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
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
        return invalidInput(validated.message);
      }
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "zone", zoneId, user);
      }
      const task = await readTaskRow(client, id);
      if (!task.ok) return task;
      const taskAfter = rowToTask({
        ...task.row,
        zone_id: validated.value ?? null,
      });
      const event = buildLifecycleEvent({
        taskId: task.row.id,
        type: "zoned",
        actorId: normalizeIdentity(user.email),
        payload: { zoneId: validated.value ?? null },
      });
      return commitOnlineTransition(task.row.id, event, taskAfter, {
        zone_id: validated.value ?? null,
      });
    },
  };
}
