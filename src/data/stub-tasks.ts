import { mintClientId } from "./offline";
import type { OutboxQueue } from "./offline";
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
import { DEFAULT_VILLAGE_KEY } from "./types";
import type {
  GroundworkCompleteTaskInput,
  GroundworkListQueuesResult,
  GroundworkListTaskEventsResult,
  GroundworkNewTaskPhoto,
  GroundworkOutboxBlobRef,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskQueueFilter,
  GroundworkTaskTransitionResult,
  GroundworkTasks,
  GroundworkUser,
  OfflineStore,
} from "./types";

export interface StubTasksDeps {
  /** The signed-in caller, for attribution and sign-out gating (F-007). */
  currentUser(): GroundworkUser | null;
  /** The stub's injectable clock (same `now` the rest of the stub uses). */
  now(): string;
  /**
   * M4 (F-033): the durable offline store behind the read model — the boot
   * load and every write-through target.
   */
  offlineStore: OfflineStore;
  /** M4 (F-033): the durable outbox the records queue onto. */
  outbox: OutboxQueue;
}

/**
 * §7.3/§7.4/§7.5 tasks on the stub provider (F-007 capture/listing, F-021
 * lifecycle, F-048 zone assignment): the in-memory read model + the offline
 * persist/enqueue plumbing (F-033/F-035), split from stub.ts along the task
 * seam (F-059) — the same factory shape createStubZones uses.
 */
export function createStubTasks(deps: StubTasksDeps): GroundworkTasks {
  const { currentUser, now, offlineStore, outbox } = deps;

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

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

  return {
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
        // F-062: a GENERATED task starts with the schedule's routing tags
        // and provenance (captures leave these absent, F-021).
        team: validated.value.team,
        specialtyTags: validated.value.specialtyTags,
        scheduleId: validated.value.scheduleId,
        generationRunId: validated.value.generationRunId,
        scheduledFor: validated.value.scheduledFor,
        createdBy: normalizeIdentity(user.email),
        createdAt: now(),
      };
      tasks.push({ seq: taskSequence, task });
      // §7.4: creation is recorded like every later transition (F-021).
      // A capture with a zone records the initial reference in the
      // created event's payload (F-048) — history's zone baseline. A
      // GENERATED task's created event carries its provenance (F-062).
      const createdPayload: GroundworkTaskEventPayload = {
        description: task.description,
      };
      if (task.zoneId !== undefined) createdPayload.zoneId = task.zoneId;
      if (task.scheduleId !== undefined) {
        createdPayload.scheduleId = task.scheduleId;
      }
      if (task.generationRunId !== undefined) {
        createdPayload.generationRunId = task.generationRunId;
      }
      if (task.scheduledFor !== undefined) {
        createdPayload.scheduledFor = task.scheduledFor;
      }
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
  };
}
