/**
 * Groundwork data seam — the single typed boundary for all app data and auth
 * access (decision recorded in the design doc Amendment record, 2026-11-30;
 * F-001 spec).
 *
 * Two implementations sit behind these types: a deterministic stub (default)
 * and a Supabase-backed adapter (selected only when VITE_SUPABASE_URL +
 * VITE_SUPABASE_ANON_KEY are present). M1 shipped the auth/session methods
 * (F-002) and the account-management methods (F-003); M2 added task
 * capture/listing (F-007); M3 adds the lifecycle surface — queues, claim &
 * assign, release, completion, PM tag corrections, and the append-only event
 * history (F-021). Board UI lands with F-022/F-023.
 */

import type {
  GroundworkCreateZoneResult,
  GroundworkGetZoneResult,
  GroundworkListZonesResult,
  GroundworkNewZone,
  GroundworkRetireZoneResult,
  GroundworkUpdateZoneResult,
  GroundworkZoneUpdate,
} from "./zone-types";
import type { GroundworkOverlays } from "./overlay-types";

/** Roles per design doc §7.2. */
export type GroundworkRole = "property-manager" | "gardening-team" | "lawn-team";

/** The three §7.2 roles, canonical order (shared by every provider). */
export const GROUNDWORK_ROLES: readonly GroundworkRole[] = [
  "property-manager",
  "gardening-team",
  "lawn-team",
];

export interface GroundworkUser {
  email: string;
  displayName: string;
  role: GroundworkRole;
  enabled: boolean;
}

export interface GroundworkSession {
  user: GroundworkUser;
}

export type GroundworkSignInResult =
  | { ok: true; session: GroundworkSession }
  | {
      ok: false;
      reason: "unavailable" | "invalid-credentials" | "disabled";
      message: string;
    };

export interface GroundworkAuth {
  signIn(email: string, password: string): Promise<GroundworkSignInResult>;
  signOut(): Promise<void>;
  getSession(): Promise<GroundworkSession | null>;
  onAuthChange(
    listener: (session: GroundworkSession | null) => void,
  ): () => void;
}

/** Input for createAccount (F-003). */
export interface GroundworkNewAccount {
  email: string;
  password: string;
  displayName: string;
  role: GroundworkRole;
}

export type GroundworkCreateAccountResult =
  | { ok: true; account: GroundworkUser }
  | {
      ok: false;
      reason:
        | "unauthorized"
        | "duplicate-email"
        | "invalid-input"
        | "unavailable";
      message: string;
    };

export type GroundworkListAccountsResult =
  | { ok: true; accounts: GroundworkUser[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

export type GroundworkSetAccountEnabledResult =
  | { ok: true; account: GroundworkUser }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/**
 * Staff-account management (F-003, design doc §7.12). Every method is
 * property-manager only; any other caller (including signed-out) receives
 * reason "unauthorized". Accounts are identified by email — the natural key
 * (GroundworkUser has no separate id field). There is deliberately NO
 * deletion method: §7.17 is correct-forward, accounts are disabled only.
 */
export interface GroundworkAccounts {
  listAccounts(): Promise<GroundworkListAccountsResult>;
  createAccount(
    input: GroundworkNewAccount,
  ): Promise<GroundworkCreateAccountResult>;
  setAccountEnabled(
    id: string,
    enabled: boolean,
  ): Promise<GroundworkSetAccountEnabledResult>;
}

/**
 * Phase 1 runs a single village with no tenant-switching UI (design doc
 * §7.15): both adapters stamp every task with this key. The schema and seam
 * carry the village key from day one; multi-village selection is a later
 * milestone's concern.
 */
export const DEFAULT_VILLAGE_KEY = "default";

/**
 * Lifecycle statuses per §7.4 (F-021): New → Assigned/Claimed → Done.
 * "Claimed" and "assigned" share the "assigned" status — the event history
 * distinguishes them. D1 (Amendment 2026-12-01): §7.4's optional "blocked"
 * status is deferred, revisit on field evidence.
 */
export type GroundworkTaskStatus = "new" | "assigned" | "done";

/** Canonical status order (shared by every provider; migration 0002 check). */
export const GROUNDWORK_TASK_STATUSES: readonly GroundworkTaskStatus[] = [
  "new",
  "assigned",
  "done",
];

/**
 * §7.3 team tags. Teams are cross-capable (§7.2) — the tag routes queueing,
 * it never gates who may claim or complete the work.
 */
export type GroundworkTaskTeam = "gardening" | "lawn";

/** The two §7.3 team tags, canonical order. */
export const GROUNDWORK_TASK_TEAMS: readonly GroundworkTaskTeam[] = [
  "gardening",
  "lawn",
];

/** How a task's location was captured (F-007; §7.5 GPS/free-pin). */
export type GroundworkTaskLocationSource = "gps" | "manual" | "none";

export interface GroundworkTaskLocation {
  lat?: number;
  lon?: number;
  accuracyM?: number;
  note?: string;
  source: GroundworkTaskLocationSource;
}

/**
 * Optional resident-request fields (§7.7). Minimal-PII default: the
 * requester's name is optional and off by default in the UI (F-009's
 * concern, not the seam's).
 */
export interface GroundworkTaskResident {
  unit?: string;
  luminRef?: string;
  requesterName?: string;
}

/** A captured task (F-007). photoRefs are provider-shaped strings: in-memory
 * data URLs on the stub, storage paths on Supabase. */
export interface GroundworkTask {
  id: string;
  villageKey: string;
  description: string;
  photoRefs: string[];
  location: GroundworkTaskLocation;
  status: GroundworkTaskStatus;
  resident?: GroundworkTaskResident;
  /** §7.3 team tag; absent = untagged (D4: claimable by anyone). */
  team?: GroundworkTaskTeam;
  /** §7.3 optional specialty tags (e.g. irrigation). */
  specialtyTags?: string[];
  /**
   * §7.6 zone/villa reference (F-048); absent = no zone attached
   * (selection is optional). Shape-validated; existence is the FK's (0006).
   */
  zoneId?: string;
  /**
   * §7.3/§7.4 current owner (claimer or PM assignee) — the email identity
   * key, same as createdBy. Absent while the task is "new" (including after
   * a release, D3).
   */
  ownerId?: string;
  /** Email of the signed-in user who captured the task (the identity key). */
  createdBy: string;
  /** ISO timestamp of capture. */
  createdAt: string;
}

/**
 * Photo bytes handed to the seam at capture (F-007). Compression is F-009's
 * job; whether photos are required at the UI is decided there too — the seam
 * permits photo-less tasks so F-008's text-only capture path works.
 */
export interface GroundworkNewTaskPhoto {
  bytes: Uint8Array;
  filename: string;
  mime: string;
}

/** Input for createTask (F-007). Location/resident are optional; a task with
 * neither is a plain text capture. */
export interface GroundworkNewTask {
  description: string;
  photos?: GroundworkNewTaskPhoto[];
  location?: GroundworkTaskLocation;
  resident?: GroundworkTaskResident;
  /** §7.6 optional zone/villa reference (F-048); absent = no zone. */
  zoneId?: string;
}

export type GroundworkCreateTaskResult =
  | { ok: true; task: GroundworkTask }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkListRecentTasksResult =
  | { ok: true; tasks: GroundworkTask[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/**
 * Filter for listQueues (F-021, §7.3 + D4). Done tasks are excluded unless
 * `includeDone` is set (D4: queues list oldest-unfinished-first; done work
 * stays reachable through this flag or the task detail).
 */
export interface GroundworkTaskQueueFilter {
  /** `"untagged"` selects tasks with no team tag (D4). */
  team?: GroundworkTaskTeam | "untagged";
  /** Only tasks carrying this specialty tag. */
  specialtyTag?: string;
  /** Include done tasks; excluded by default (D4). */
  includeDone?: boolean;
}

export type GroundworkListQueuesResult =
  | { ok: true; tasks: GroundworkTask[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/** Input for completeTask (F-021, §7.5): both fields optional — a completion
 * photo is encouraged but not blocking; the actor record is mandatory. */
export interface GroundworkCompleteTaskInput {
  note?: string;
  photos?: GroundworkNewTaskPhoto[];
}

/** Input for updateTaskTags (F-021, D3): each provided field replaces the
 * stored value; `team: null` clears the tag (making the task untagged) and
 * an empty specialtyTags array clears the list. */
export interface GroundworkTaskTagUpdate {
  team?: GroundworkTaskTeam | null;
  specialtyTags?: string[];
}

/** Event types appended on every lifecycle mutation (F-021, §7.4). */
export type GroundworkTaskEventType =
  | "created"
  | "claimed"
  | "assigned"
  | "released"
  | "completed"
  | "tagged"
  | "zoned";

export const GROUNDWORK_TASK_EVENT_TYPES: readonly GroundworkTaskEventType[] = [
  "created",
  "claimed",
  "assigned",
  "released",
  "completed",
  "tagged",
  "zoned",
];

/**
 * Per-type event payloads (F-021). Each event type sets only its documented
 * keys: created → description (+ zoneId when the capture carried a zone,
 * F-048); claimed/assigned → ownerId; released → previousOwnerId; completed
 * → note?/photoRefs; tagged → team (null when untagged)/specialtyTags; zoned
 * → zoneId (null when cleared — §7.17 correct-forward, F-048). Open shape:
 * M4's offline outbox replays these events (§7.9) and may extend payloads.
 */
export interface GroundworkTaskEventPayload {
  description?: string;
  ownerId?: string;
  previousOwnerId?: string;
  note?: string;
  photoRefs?: string[];
  team?: GroundworkTaskTeam | null;
  specialtyTags?: string[];
  zoneId?: string | null;
}

/**
 * One append-only lifecycle record (F-021, §7.4/§7.17): actor + timestamp on
 * every transition. No seam method mutates or removes events — they are the
 * correction record itself.
 */
export interface GroundworkTaskEvent {
  id: string;
  taskId: string;
  type: GroundworkTaskEventType;
  actorId: string;
  /** ISO timestamp of the transition. */
  at: string;
  payload: GroundworkTaskEventPayload;
}

export type GroundworkListTaskEventsResult =
  | { ok: true; events: GroundworkTaskEvent[] }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/**
 * Result of every lifecycle mutation (F-021). Transition and permission
 * rules are enforced here at the seam: invalid transitions refuse with
 * reason "invalid-input", permission violations with "unauthorized", and
 * unknown task ids with "not-found" — with explicit messages.
 */
export type GroundworkTaskTransitionResult =
  | { ok: true; task: GroundworkTask }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "invalid-input" | "unavailable";
      message: string;
    };

/**
 * Task capture and listing (F-007, design doc §7.5/§7.7) plus the M3
 * lifecycle surface (F-021, §7.3/§7.4): team/specialty queues, claim & assign,
 * release (D3), completion (D2), PM-only tag corrections (D3), and the
 * append-only event history. Any signed-in member of the village may create,
 * read, and claim; signed-out callers receive reason "unauthorized". There
 * is deliberately NO deletion method and NO event-mutation method: §7.17 is
 * correct-forward — work is corrected with follow-up recorded events, never
 * removed (mirrors GroundworkAccounts above).
 */
export interface GroundworkTasks {
  createTask(input: GroundworkNewTask): Promise<GroundworkCreateTaskResult>;
  /** Newest-first, bounded by limit, scoped to the session's village. */
  listRecentTasks(limit: number): Promise<GroundworkListRecentTasksResult>;
  /**
   * §7.3 queues (F-021): oldest-unfinished-first (D4), done excluded by
   * default, filterable by team (incl. the untagged queue, D4) and optional
   * specialty tag; scoped to the session's village.
   */
  listQueues(
    filter?: GroundworkTaskQueueFilter,
  ): Promise<GroundworkListQueuesResult>;
  /**
   * §7.3 claim: any signed-in staff member takes an unowned ("new") task;
   * claiming an owned or done task is refused (invalid-input). Appends a
   * `claimed` event.
   */
  claimTask(id: string): Promise<GroundworkTaskTransitionResult>;
  /**
   * §7.3 assign: PM-only, legal from "new" or when re-assigning an owned
   * task. Appends an `assigned` event.
   */
  assignTask(id: string, userId: string): Promise<GroundworkTaskTransitionResult>;
  /**
   * D3 release: the current owner or the PM returns the task to "new".
   * Appends a `released` event.
   */
  releaseTask(id: string): Promise<GroundworkTaskTransitionResult>;
  /**
   * §7.5/D2 completion: the owner or the PM marks an "assigned" task done;
   * note and photos optional (photo rules as createTask). Appends a
   * `completed` event carrying the actor (mandatory), note, and photo refs.
   */
  completeTask(
    id: string,
    input?: GroundworkCompleteTaskInput,
  ): Promise<GroundworkTaskTransitionResult>;
  /**
   * D3 tag correction: PM-only, at any lifecycle stage (§7.17
   * correct-forward). Appends a `tagged` event.
   */
  updateTaskTags(
    id: string,
    update: GroundworkTaskTagUpdate,
  ): Promise<GroundworkTaskTransitionResult>;
  /**
   * F-048 zone correction: PM-only, any lifecycle stage (§7.6/§7.17
   * correct-forward). `zoneId: null` clears it; appends a `zoned` event
   * (history shows prior → corrected with actor + timestamp).
   */
  updateTaskZone(
    id: string,
    zoneId: string | null,
  ): Promise<GroundworkTaskTransitionResult>;
  /** Full append-only event history for one task, oldest → newest (§7.4). */
  listTaskEvents(id: string): Promise<GroundworkListTaskEventsResult>;
}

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

/**
 * §7.6 zones/villas (F-045) live in zone-types.ts (the 700-line module
 * budget, F-041) and are re-exported here so "./types" stays the one import
 * path for every seam type.
 */
export type {
  GroundworkCreateZoneResult,
  GroundworkGetZoneResult,
  GroundworkListZonesResult,
  GroundworkNewZone,
  GroundworkRetireZoneResult,
  GroundworkUpdateZoneResult,
  GroundworkZone,
  GroundworkZoneKind,
  GroundworkZonePoint,
  GroundworkZoneUpdate,
} from "./zone-types";
export { GROUNDWORK_ZONE_KINDS } from "./zone-types";

/**
 * §7.6 map overlays (F-047) live in overlay-types.ts (the 700-line module
 * budget, F-041) and are re-exported here so "./types" stays the one import
 * path for every seam type.
 */
export type {
  GroundworkGetOverlayResult,
  GroundworkMapOverlay,
  GroundworkNewOverlay,
  GroundworkOverlayBounds,
  GroundworkOverlayUpdate,
  GroundworkOverlays,
  GroundworkUpdateOverlayResult,
  GroundworkUploadOverlayResult,
} from "./overlay-types";
export {
  OVERLAY_DEFAULT_OPACITY,
  OVERLAY_MIME_ALLOWLIST,
  OVERLAY_MIME_MESSAGE,
  OVERLAY_SCALE_STEP,
  OVERLAY_TRACING_OPACITY,
} from "./overlay-types";

/**
 * §7.6 zones/villas on the data seam (F-045): PM-gated create/edit/
 * soft-retire; reads open to signed-in staff. Zones stay online-managed
 * (§7.9 enumerates the offline ops; zone CRUD is not one of them).
 */
export interface GroundworkZones {
  /** Active (non-retired) zones — pickers, suggestions, the map overlay. */
  listActiveZones(): Promise<GroundworkListZonesResult>;
  /** By-id lookup, including retired zones (§7.17 history by id). */
  getZone(id: string): Promise<GroundworkGetZoneResult>;
  /** PM-only: draw a new zone (polygon) or villa (pin). */
  createZone(input: GroundworkNewZone): Promise<GroundworkCreateZoneResult>;
  /** PM-only: correct a zone's name and/or geometry (§7.6/§7.17). */
  updateZone(
    id: string,
    update: GroundworkZoneUpdate,
  ): Promise<GroundworkUpdateZoneResult>;
  /** PM-only: soft-retire — out of active lists, resolvable by id (§7.17). */
  retireZone(id: string): Promise<GroundworkRetireZoneResult>;
}

export interface GroundworkData {
  auth: GroundworkAuth;
  accounts: GroundworkAccounts;
  tasks: GroundworkTasks;
  /** M5 zones/villas seam (F-045, §7.6): PM-gated CRUD + soft-retire. */
  zones: GroundworkZones;
  /** M5 map-overlay seam (F-047, §7.6): PM-gated upload + trace state. */
  overlays: GroundworkOverlays;
  /** M4 offline seam (F-033, §7.9): connectivity + the durable outbox. */
  offline: GroundworkOffline;
}

/**
 * Provider-selection config, sourced from env in src/data/index.ts.
 */
export interface DataProviderConfig {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  /**
   * Isolated-data-dir hook from the M0 plan (Task 5 Step 1,
   * GROUNDWORK_DATA_URL). The stub ignores it; the backend-backed adapter
   * (F-002+) honors it. Reading it here keeps the app booting cleanly when
   * the E2E harness sets it.
   */
  backendUrl?: string;
}
