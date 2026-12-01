import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import type {
  DataProviderConfig,
  GroundworkAccounts,
  GroundworkCompleteTaskInput,
  GroundworkCreateAccountResult,
  GroundworkCreateTaskResult,
  GroundworkData,
  GroundworkListAccountsResult,
  GroundworkListQueuesResult,
  GroundworkListRecentTasksResult,
  GroundworkListTaskEventsResult,
  GroundworkNewTaskPhoto,
  GroundworkOutboxBlobRef,
  GroundworkOutboxPayload,
  GroundworkRole,
  GroundworkSession,
  GroundworkSetAccountEnabledResult,
  GroundworkSignInResult,
  GroundworkStoredTask,
  GroundworkStoredTaskEvent,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskEventType,
  GroundworkTaskLocation,
  GroundworkTaskQueueFilter,
  GroundworkTaskResident,
  GroundworkTaskTagUpdate,
  GroundworkTaskTransitionResult,
  GroundworkTasks,
  GroundworkConnectivity,
  GroundworkUser,
  OfflineStore,
} from "./types";
import {
  DEFAULT_VILLAGE_KEY,
  GROUNDWORK_ROLES,
  GROUNDWORK_TASK_EVENT_TYPES,
  GROUNDWORK_TASK_STATUSES,
  GROUNDWORK_TASK_TEAMS,
} from "./types";
import {
  createDefaultConnectivity,
  createDefaultOfflineStore,
  createOutboxQueue,
  mintClientId,
} from "./offline";
import {
  TASK_LIFECYCLE_MESSAGES,
  TASK_LOCATION_SOURCES,
  TASK_OWNER_PERMISSION_MESSAGES,
  normalizeIdentity,
  taskTransitionRefusal,
  validateCompleteTask,
  validateNewTask,
  validateTaskTags,
} from "./task-validation";

/**
 * The slice of supabase-js the adapter uses, declared structurally so tests
 * can inject a deterministic mock client (F-002 spec: no network in tests).
 * The real @supabase/supabase-js client satisfies this shape.
 */
export interface SupabaseAuthClient {
  auth: {
    signInWithPassword(credentials: {
      email: string;
      password: string;
    }): Promise<{
      data: { session: SupabaseAuthSession | null };
      error: SupabaseAuthErrorLike | null;
    }>;
    signOut(): Promise<{ error: SupabaseAuthErrorLike | null }>;
    getSession(): Promise<{
      data: { session: SupabaseAuthSession | null };
      error: SupabaseAuthErrorLike | null;
    }>;
    onAuthStateChange(
      callback: (event: string, session: SupabaseAuthSession | null) => void,
    ): { data: { subscription: { unsubscribe(): void } } };
  };
}

export interface SupabaseAuthSession {
  user: {
    email?: string;
    /** Admin-only (never self-editable) — the role authorization source. */
    app_metadata?: Record<string, unknown>;
    user_metadata?: Record<string, unknown>;
  };
  /** The caller's JWT; sent to the create-staff function (F-003). */
  access_token?: string;
}

interface SupabaseAuthErrorLike {
  message: string;
  status?: number;
}

/** The private photo bucket this adapter uploads to (F-007; migration 0001). */
const TASK_PHOTO_BUCKET = "task-photos";

/**
 * The tasks-table row this adapter writes and reads (column names per
 * supabase/migrations/0001_tasks.sql and 0002_task_lifecycle.sql).
 */
export interface SupabaseTaskRow {
  id: string;
  village_key: string;
  description: string;
  photo_refs: string[] | null;
  location_source: string | null;
  location_lat: number | null;
  location_lon: number | null;
  location_accuracy_m: number | null;
  location_note: string | null;
  status: string | null;
  team: string | null;
  specialty_tags: string[] | null;
  owner_id: string | null;
  resident_unit: string | null;
  resident_lumin_ref: string | null;
  resident_requester_name: string | null;
  created_by: string | null;
  created_at: string | null;
}

/** The tasks-table row this adapter writes (migrations 0001 + 0002). */
export interface SupabaseTasksInsert {
  id: string;
  village_key: string;
  description: string;
  photo_refs: string[];
  location_source: string;
  location_lat: number | null;
  location_lon: number | null;
  location_accuracy_m: number | null;
  location_note: string | null;
  status: string;
  team: string | null;
  specialty_tags: string[];
  owner_id: string | null;
  resident_unit: string | null;
  resident_lumin_ref: string | null;
  resident_requester_name: string | null;
  created_by: string;
  created_at: string;
}

/** The tasks-table columns a lifecycle mutation writes (F-021). */
export type SupabaseTasksUpdate = Partial<SupabaseTasksInsert>;

/** The task_events row this adapter writes and reads (migration 0002). */
export interface SupabaseTaskEventRow {
  id: string;
  task_id: string;
  village_key: string;
  type: string | null;
  actor_id: string | null;
  at: string | null;
  payload: Record<string, unknown> | null;
}

/** The task_events row this adapter writes (append-only, F-021). */
export interface SupabaseTaskEventsInsert {
  id: string;
  task_id: string;
  village_key: string;
  type: string;
  actor_id: string;
  at: string;
  payload: GroundworkTaskEventPayload;
}

/**
 * The slice of the tasks query builder this adapter uses, declared
 * structurally (thenable, like the real supabase-js PostgrestFilterBuilder)
 * so tests can inject a deterministic mock.
 */
export interface SupabaseTasksSelectQuery
  extends PromiseLike<{
    data: SupabaseTaskRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabaseTasksSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabaseTasksSelectQuery;
  limit(count: number): SupabaseTasksSelectQuery;
}

/** The update-builder slice a lifecycle mutation uses (F-021). */
export interface SupabaseTasksUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabaseTasksUpdateQuery;
}

export interface SupabaseTasksTable {
  insert(row: SupabaseTasksInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseTasksSelectQuery;
  update(row: SupabaseTasksUpdate): SupabaseTasksUpdateQuery;
}

/** The event-history query builder slice (F-021, listTaskEvents). */
export interface SupabaseTaskEventsSelectQuery
  extends PromiseLike<{
    data: SupabaseTaskEventRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabaseTaskEventsSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabaseTaskEventsSelectQuery;
}

/** The task_events table slice: insert + select only — there is no update
 * or delete on this table anywhere in the adapter (§7.17 append-only). */
export interface SupabaseTaskEventsTable {
  insert(row: SupabaseTaskEventsInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseTaskEventsSelectQuery;
}

/** The slice of supabase-js Storage this adapter uses (photo upload, F-007). */
export interface SupabaseStorageBucket {
  upload(
    path: string,
    body: Uint8Array,
    options?: { contentType?: string },
  ): Promise<{
    data: { path: string } | null;
    error: SupabaseAuthErrorLike | null;
  }>;
}

export interface SupabaseStorageClient {
  from(bucket: string): SupabaseStorageBucket;
}

const signedOut = (message: string) =>
  ({ ok: false, reason: "unauthorized", message }) as const;

/**
 * Task ids are generated client-side so photo storage paths can include
 * them before the row is inserted. crypto.randomUUID requires a secure
 * context; the fallback keeps plain-http LAN deployments working.
 */
function newTaskId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `task-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Event ids are client-generated like task ids (same secure-context
 * fallback; migration 0002 stores them unique per row). */
function newEventId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `event-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** A row's lifecycle status; "new" fallback is unreachable while the
 * migration 0002 check constraint holds (same defensive pattern as
 * locationFromRow). */
function rowStatus(row: SupabaseTaskRow): "new" | "assigned" | "done" {
  return (
    GROUNDWORK_TASK_STATUSES.find(
      (candidate) => candidate === row.status,
    ) ?? "new"
  );
}

/** Storage path: village/task/photo — village-scoped from the start (§7.15). */
function taskPhotoPath(
  taskId: string,
  index: number,
  filename: string,
): string {
  return `${DEFAULT_VILLAGE_KEY}/${taskId}/${index + 1}-${safeFilename(filename)}`;
}

/** Completion-evidence storage path (F-021, §7.5), sibling of the capture
 * paths: village/task/done/photo. */
function completedPhotoPath(
  taskId: string,
  index: number,
  filename: string,
): string {
  return `${DEFAULT_VILLAGE_KEY}/${taskId}/done/${index + 1}-${safeFilename(filename)}`;
}

function safeFilename(filename: string): string {
  const safe = filename.trim().replace(/[^A-Za-z0-9._-]+/g, "-");
  return safe.length > 0 ? safe : "photo";
}

function locationFromRow(row: SupabaseTaskRow): GroundworkTaskLocation {
  const source =
    TASK_LOCATION_SOURCES.find((candidate) => candidate === row.location_source) ??
    "none";
  const location: GroundworkTaskLocation = { source };
  if (row.location_lat !== null) location.lat = row.location_lat;
  if (row.location_lon !== null) location.lon = row.location_lon;
  if (row.location_accuracy_m !== null) location.accuracyM = row.location_accuracy_m;
  if (row.location_note !== null) location.note = row.location_note;
  return location;
}

function residentFromRow(row: SupabaseTaskRow): GroundworkTaskResident | undefined {
  const resident: GroundworkTaskResident = {};
  if (row.resident_unit !== null) resident.unit = row.resident_unit;
  if (row.resident_lumin_ref !== null) resident.luminRef = row.resident_lumin_ref;
  if (row.resident_requester_name !== null) {
    resident.requesterName = row.resident_requester_name;
  }
  return Object.keys(resident).length > 0 ? resident : undefined;
}

/** Maps a tasks-table row to the seam's GroundworkTask. Nullable columns map
 * to absent fields; unknown location sources map to "none" (the schema
 * default) and unknown statuses/teams are unreachable while the migration's
 * check constraints hold. */
function rowToTask(row: SupabaseTaskRow): GroundworkTask {
  const task: GroundworkTask = {
    id: row.id,
    villageKey: row.village_key,
    description: row.description,
    photoRefs: row.photo_refs ?? [],
    location: locationFromRow(row),
    status:
      GROUNDWORK_TASK_STATUSES.find(
        (candidate) => candidate === row.status,
      ) ?? "new",
    resident: residentFromRow(row),
    createdBy: row.created_by ?? "",
    createdAt: row.created_at ?? "",
  };
  const team = GROUNDWORK_TASK_TEAMS.find(
    (candidate) => candidate === row.team,
  );
  if (team !== undefined) task.team = team;
  const specialtyTags = (row.specialty_tags ?? []).filter(
    (tag) => tag.length > 0,
  );
  if (specialtyTags.length > 0) task.specialtyTags = specialtyTags;
  if (row.owner_id !== null && row.owner_id.length > 0) {
    task.ownerId = row.owner_id;
  }
  return task;
}

/** Maps a task_events row to the seam's GroundworkTaskEvent (F-021). The
 * payload jsonb is written only by this adapter (insert policy requires
 * actor_id = auth.email()), so the cast is trusted; an unknown type is
 * unreachable while the migration's check constraint holds. */
function rowToEvent(row: SupabaseTaskEventRow): GroundworkTaskEvent {
  const payload: GroundworkTaskEventPayload =
    row.payload === null || typeof row.payload !== "object"
      ? {}
      : { ...row.payload };
  return {
    id: row.id,
    taskId: row.task_id,
    type:
      GROUNDWORK_TASK_EVENT_TYPES.find(
        (candidate) => candidate === row.type,
      ) ?? "created",
    actorId: row.actor_id ?? "",
    at: row.at ?? "",
    payload,
  };
}

/**
 * The full structural client: auth (above) plus the PostgREST and Storage
 * slices the task methods use (F-007, F-021). The real supabase-js client
 * satisfies this shape. The task_events overload precedes the string one so
 * it wins overload resolution.
 */
export interface SupabaseDataClient extends SupabaseAuthClient {
  from(table: "task_events"): SupabaseTaskEventsTable;
  from(table: string): SupabaseTasksTable;
  storage: SupabaseStorageClient;
}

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
}

/**
 * Supabase-backed provider (F-002): email + password sign-in via
 * supabase-js Auth (design doc §7.12 — app-managed accounts, no Google
 * sign-in). Selected only when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
 * are both present — selection lives in src/data/index.ts, and the env
 * values stay outside the repo (secret-scan enforces).
 *
 * supabase-js persists its own session (device-local by default), so the
 * adapter does not add a second persistence layer. Roles are read from
 * app_metadata — admin-only, written by the create-staff function, and the
 * same authoritative source the function authorizes against (Amendment
 * 2026-11-30; user_metadata is self-editable, so its role is display-only).
 * The user_metadata fallback covers accounts created by hand in the
 * Supabase dashboard. Disabled accounts cannot sign in through Supabase
 * Auth at all, so any session that resolves is treated as enabled.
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

  const invalidInput = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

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
    kind: "claim" | "assign" | "release" | "complete" | "tags",
    argument: string | GroundworkCompleteTaskInput | GroundworkTaskTagUpdate | undefined,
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

  function roleFromMetadata(value: unknown): GroundworkRole {
    return GROUNDWORK_ROLES.find((role) => role === value) ?? "gardening-team";
  }

  function mapSession(sbSession: SupabaseAuthSession): GroundworkSession {
    const email = sbSession.user.email ?? "";
    const appMetadata = sbSession.user.app_metadata ?? {};
    const metadata = sbSession.user.user_metadata ?? {};
    const rawName = metadata.display_name;
    const displayName =
      typeof rawName === "string" && rawName.trim().length > 0
        ? rawName.trim()
        : email.split("@")[0];
    return {
      user: {
        email,
        displayName,
        // app_metadata is the authoritative role source (Amendment
        // 2026-11-30): user_metadata.role is self-editable and only a
        // display fallback for hand-created dashboard accounts.
        role: roleFromMetadata(appMetadata.role ?? metadata.role),
        enabled: true,
      },
    };
  }

  /**
   * Calls the deployed create-staff edge function (F-003). The caller's own
   * JWT authorizes the request; the function re-verifies the property-manager
   * role server-side and uses its env-configured admin key — no privileged
   * credential ever reaches the browser. Responses mirror the seam's result
   * shapes exactly.
   */
  async function callCreateStaff(
    payload: Record<string, unknown>,
  ): Promise<
    | GroundworkCreateAccountResult
    | GroundworkListAccountsResult
    | GroundworkSetAccountEnabledResult
  > {
    const { data } = await client.auth.getSession();
    const token = data.session?.access_token;
    if (typeof token !== "string" || token.length === 0) {
      return {
        ok: false,
        reason: "unauthorized",
        message: "Sign in as the property manager to manage staff accounts",
      };
    }
    try {
      const response = await fetchFn(
        `${supabaseUrl}/functions/v1/create-staff`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: supabaseAnonKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );
      const body: unknown = await response.json();
      if (
        body === null ||
        typeof body !== "object" ||
        typeof (body as { ok?: unknown }).ok !== "boolean"
      ) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Account service returned an unexpected response (HTTP ${response.status})`,
        };
      }
      return body as
        | GroundworkCreateAccountResult
        | GroundworkListAccountsResult
        | GroundworkSetAccountEnabledResult;
    } catch {
      return {
        ok: false,
        reason: "unavailable",
        message: "The account service is unavailable",
      };
    }
  }

  const accounts: GroundworkAccounts = {
    listAccounts: () =>
      callCreateStaff({ action: "list" }) as Promise<GroundworkListAccountsResult>,
    createAccount: (input) =>
      callCreateStaff({
        action: "create",
        email: input.email,
        password: input.password,
        displayName: input.displayName,
        role: input.role,
      }) as Promise<GroundworkCreateAccountResult>,
    setAccountEnabled: (id, enabled) =>
      callCreateStaff({
        action: "set-enabled",
        id,
        enabled,
      }) as Promise<GroundworkSetAccountEnabledResult>,
  };

  /**
   * Reads the signed-in user, or null when signed out. getSession reads the
   * locally persisted session — no network call — so every signed-out
   * refusal happens before any request (F-007; F-021 adds the role for the
   * PM-only methods).
   */
  async function currentUser(): Promise<GroundworkUser | null> {
    const { data } = await client.auth.getSession();
    return data.session === null ? null : mapSession(data.session).user;
  }

  /** Reads one village-scoped task row, or refuses with not-found. */
  async function readTaskRow(
    id: string,
  ): Promise<
    | { ok: true; row: SupabaseTaskRow }
    | { ok: false; reason: "not-found" | "unavailable"; message: string }
  > {
    const { data: rows, error } = await client
      .from("tasks")
      .select()
      .eq("id", id)
      .eq("village_key", DEFAULT_VILLAGE_KEY);
    if (error !== null) {
      return {
        ok: false,
        reason: "unavailable",
        message: `Could not load the task: ${error.message}`,
      };
    }
    const row = (rows ?? [])[0];
    return row === undefined
      ? {
          ok: false,
          reason: "not-found",
          message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
        }
      : { ok: true, row };
  }

  /**
   * Builds one lifecycle event with a client-minted id (F-033: minted once
   * at transition time so every outbox record is self-contained and a
   * failed attempt's replay reuses the same id — §7.9).
   */
  function buildLifecycleEvent(input: {
    taskId: string;
    type: GroundworkTaskEventType;
    actorId: string;
    payload: GroundworkTaskEventPayload;
  }): GroundworkTaskEvent {
    return {
      id: newEventId(),
      taskId: input.taskId,
      type: input.type,
      actorId: input.actorId,
      at: new Date().toISOString(),
      payload: input.payload,
    };
  }

  /**
   * Inserts one lifecycle event row (§7.4). Event-first ordering in the
   * mutations: §7.5's who-marked-done record (and every transition record)
   * must never be lost, so the event lands before the status change; a
   * failed status update then leaves an event without a transition, which
   * queue views ignore because they read the tasks table.
   */
  async function insertTaskEvent(
    event: GroundworkTaskEvent,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const { error } = await client.from("task_events").insert({
      id: event.id,
      task_id: event.taskId,
      village_key: DEFAULT_VILLAGE_KEY,
      type: event.type,
      actor_id: event.actorId,
      at: event.at,
      payload: event.payload,
    });
    return error === null
      ? { ok: true }
      : { ok: false, message: `Could not save the task event: ${error.message}` };
  }

  /** Applies one lifecycle update to the village-scoped task row. */
  async function updateTaskRow(
    id: string,
    changes: SupabaseTasksUpdate,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const { error } = await client
      .from("tasks")
      .update(changes)
      .eq("id", id)
      .eq("village_key", DEFAULT_VILLAGE_KEY);
    return error === null
      ? { ok: true }
      : { ok: false, message: `Could not update the task: ${error.message}` };
  }

  const tasks: GroundworkTasks = {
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
        payload: { description: value.description },
      };
      const buildTask = (photoRefs: string[]): GroundworkTask => ({
        id,
        villageKey: DEFAULT_VILLAGE_KEY,
        description: value.description,
        photoRefs,
        location: value.location,
        status: "new",
        resident: value.resident,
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
        // post-capture, D3; claims start from "new").
        team: null,
        specialty_tags: [],
        owner_id: null,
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

    /** §7.3 claim: any signed-in staff, only from "new" (F-021). */
    async claimTask(id): Promise<GroundworkTaskTransitionResult> {
      await ensureModelLoaded();
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to claim tasks");
      if (!connectivity.online) {
        // §7.9 (F-033): offline transitions apply locally and queue.
        return applyOfflineTransition(id, "claim", undefined, user);
      }
      const task = await readTaskRow(id);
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
      const inserted = await insertTaskEvent(event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(task.row.id, {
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
      const task = await readTaskRow(id);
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
      const inserted = await insertTaskEvent(event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(task.row.id, {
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
      const task = await readTaskRow(id);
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
      const inserted = await insertTaskEvent(event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(task.row.id, {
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
      const task = await readTaskRow(id);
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
      const inserted = await insertTaskEvent(event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(task.row.id, { status: "done" });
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
      const task = await readTaskRow(id);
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
      const inserted = await insertTaskEvent(event);
      if (!inserted.ok) {
        return await queueFailedRecord(
          { kind: "lifecycle-event", payload: { event, taskAfter } },
          inserted.message,
        );
      }
      const updated = await updateTaskRow(task.row.id, {
        team,
        specialty_tags: specialtyTags,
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
      const task = await readTaskRow(id);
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

  return {
    accounts,
    tasks,
    auth: {
      async signIn(email, password): Promise<GroundworkSignInResult> {
        const { data, error } = await client.auth.signInWithPassword({
          email,
          password,
        });
        if (error !== null) {
          // A 4xx from the auth endpoint means the credentials or account
          // were rejected (unknown email, wrong password, unconfirmed or
          // banned account) — same user-facing reason as the stub.
          if (
            typeof error.status === "number" &&
            error.status >= 400 &&
            error.status < 500
          ) {
            return {
              ok: false,
              reason: "invalid-credentials",
              message: "Invalid email or password",
            };
          }
          return {
            ok: false,
            reason: "unavailable",
            message: `Sign-in is unavailable: ${error.message}`,
          };
        }
        if (data.session === null) {
          return {
            ok: false,
            reason: "unavailable",
            message: "Sign-in returned no session",
          };
        }
        return { ok: true, session: mapSession(data.session) };
      },

      async signOut(): Promise<void> {
        await client.auth.signOut();
      },

      async getSession(): Promise<GroundworkSession | null> {
        const { data } = await client.auth.getSession();
        return data.session === null ? null : mapSession(data.session);
      },

      onAuthChange(listener): () => void {
        const { data } = client.auth.onAuthStateChange(
          (_event, sbSession) => {
            listener(sbSession === null ? null : mapSession(sbSession));
          },
        );
        return () => {
          data.subscription.unsubscribe();
        };
      },
    },

    /** M4 (F-033, §7.9): connectivity state + the durable outbox view. */
    offline: {
      connectivity,
      listRecords: () => outbox.list(),
    },
  };
}
