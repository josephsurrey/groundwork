import type {
  GroundworkOverlayBounds,
  GroundworkTaskEventPayload,
  GroundworkZonePoint,
} from "./types";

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

export interface SupabaseAuthErrorLike {
  message: string;
  status?: number;
  /** PostgREST/PG error code when present ("23505" unique violation, "42501"
   * RLS refusal) — the sync backend's dedupe/refusal mapping reads it. */
  code?: string;
}

/** The signed-out refusal every signed-out read/mutation returns. */
export const signedOut = (message: string) =>
  ({ ok: false, reason: "unauthorized", message }) as const;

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
  zone_id: string | null;
  // F-062: generated-task provenance (nullable; null = captured task).
  schedule_id: string | null;
  generation_run_id: string | null;
  scheduled_for: string | null;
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
  zone_id: string | null;
  // F-062: generated-task provenance (null for captured tasks).
  schedule_id: string | null;
  generation_run_id: string | null;
  scheduled_for: string | null;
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

/**
 * The zones-table row this adapter writes and reads (F-045; migration
 * 0004_zones.sql). points is jsonb — supabase-js hands back the parsed
 * array; geometry rules (polygon ≥3 / pin = 1) are enforced by the seam
 * validators and the migration's kind check.
 */
export interface SupabaseZoneRow {
  id: string;
  village_key: string;
  kind: string | null;
  name: string | null;
  points: GroundworkZonePoint[] | null;
  created_by: string | null;
  created_at: string | null;
  edited_by: string | null;
  edited_at: string | null;
  retired: boolean | null;
}

/** The zones-table row this adapter writes (migration 0004). */
export interface SupabaseZoneInsert {
  id: string;
  village_key: string;
  kind: string;
  name: string;
  points: GroundworkZonePoint[];
  created_by: string;
  created_at: string;
  edited_by: string | null;
  edited_at: string | null;
  retired: boolean;
}

/** The zones-table columns an edit or soft-retire writes (F-045). */
export type SupabaseZoneUpdate = Partial<SupabaseZoneInsert>;

/** The zones select-builder slice (F-045: listActiveZones/getZone). */
export interface SupabaseZonesSelectQuery
  extends PromiseLike<{
    data: SupabaseZoneRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string | boolean): SupabaseZonesSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabaseZonesSelectQuery;
}

/** The zones update-builder slice (F-045: updateZone/retireZone). */
export interface SupabaseZonesUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string | boolean): SupabaseZonesUpdateQuery;
}

/**
 * The zones table slice: insert + select + update — there is deliberately
 * NO delete anywhere in the adapter (§7.17: soft-retire, never delete).
 */
export interface SupabaseZonesTable {
  insert(row: SupabaseZoneInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseZonesSelectQuery;
  update(row: SupabaseZoneUpdate): SupabaseZonesUpdateQuery;
}

/**
 * The schedules-table row this adapter writes and reads (F-062; migration
 * 0007_schedules.sql). weekdays is the ISO-numbered smallint array (1 =
 * Monday … 7 = Sunday); season/interval/weekday rules are enforced at the
 * seam (schedule-validation, F-062) and pinned by the table checks.
 */
export interface SupabaseScheduleRow {
  id: string;
  village_key: string;
  title: string | null;
  team: string | null;
  specialty_tags: string[] | null;
  zone_id: string | null;
  season_start: string | null;
  season_end: string | null;
  interval_weeks: number | null;
  weekdays: number[] | null;
  created_by: string | null;
  created_at: string | null;
  edited_by: string | null;
  edited_at: string | null;
  /** F-064: the approving proposal's id (null = direct PM write). */
  origin_proposal_id: string | null;
  retired: boolean | null;
}

/** The schedules-table row this adapter writes (migration 0007). */
export interface SupabaseScheduleInsert {
  id: string;
  village_key: string;
  title: string;
  team: string | null;
  specialty_tags: string[];
  zone_id: string | null;
  season_start: string;
  season_end: string;
  interval_weeks: number;
  weekdays: number[];
  created_by: string;
  created_at: string;
  edited_by: string | null;
  edited_at: string | null;
  /** F-064: the approving proposal's id (null = direct PM write). */
  origin_proposal_id: string | null;
  retired: boolean;
}

/** The schedules-table columns an edit or soft-retire writes (F-062). */
export type SupabaseScheduleUpdate = Partial<SupabaseScheduleInsert>;

/** The schedules select-builder slice (F-062: listSchedules/getSchedule). */
export interface SupabaseSchedulesSelectQuery
  extends PromiseLike<{
    data: SupabaseScheduleRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string | boolean): SupabaseSchedulesSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabaseSchedulesSelectQuery;
}

/** The schedules update-builder slice (F-062: updateSchedule/retireSchedule). */
export interface SupabaseSchedulesUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string | boolean): SupabaseSchedulesUpdateQuery;
}

/**
 * The schedules table slice: insert + select + update — there is
 * deliberately NO delete anywhere in the adapter (§7.17: soft-retire,
 * never delete).
 */
export interface SupabaseSchedulesTable {
  insert(row: SupabaseScheduleInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseSchedulesSelectQuery;
  update(row: SupabaseScheduleUpdate): SupabaseSchedulesUpdateQuery;
}

/**
 * The proposals-table row this adapter writes and reads (F-064; migration
 * 0008_proposals.sql). payload is the proposed schedule fields as jsonb —
 * a full definition for kind "new", a partial update for kind "change"
 * (shape is enforced at the data seam, proposal-validation; the table
 * checks pin kind/status/target invariants).
 */
export interface SupabaseProposalRow {
  id: string;
  village_key: string;
  proposer: string;
  kind: string | null;
  target_schedule_id: string | null;
  payload: GroundworkProposalPayloadJson;
  status: string | null;
  decision_by: string | null;
  decision_at: string | null;
  decision_reason: string | null;
  created_at: string | null;
}

/** The payload jsonb the proposals table stores (F-064). */
export type GroundworkProposalPayloadJson = {
  title?: string;
  team?: string | null;
  specialtyTags?: string[];
  zoneId?: string | null;
  seasonStart?: string;
  seasonEnd?: string;
  intervalWeeks?: number;
  weekdays?: number[];
};

/** The proposals-table row this adapter writes (migration 0008). */
export interface SupabaseProposalInsert {
  id: string;
  village_key: string;
  proposer: string;
  kind: string;
  target_schedule_id: string | null;
  payload: GroundworkProposalPayloadJson;
  status: string;
  decision_by: string | null;
  decision_at: string | null;
  decision_reason: string | null;
  created_at: string;
}

/** The proposals-table columns a decision writes (F-064). */
export type SupabaseProposalUpdate = Partial<SupabaseProposalInsert>;

/** The proposals select-builder slice (F-064: listProposals/readProposal). */
export interface SupabaseProposalsSelectQuery
  extends PromiseLike<{
    data: SupabaseProposalRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string | boolean): SupabaseProposalsSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabaseProposalsSelectQuery;
}

/** The proposals update-builder slice (F-064: approve/reject decisions). */
export interface SupabaseProposalsUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string | boolean): SupabaseProposalsUpdateQuery;
}

/**
 * The proposals table slice: insert + select + update — there is
 * deliberately NO delete anywhere in the adapter (§7.17 correct-forward:
 * decided proposals stay listed).
 */
export interface SupabaseProposalsTable {
  insert(row: SupabaseProposalInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseProposalsSelectQuery;
  update(row: SupabaseProposalUpdate): SupabaseProposalsUpdateQuery;
}

/**
 * The notification_preferences-table row this adapter writes and reads
 * (F-074; migration 0009_notifications.sql). One row per user — user_id is
 * the PRIMARY KEY and the owner key the RLS policies compare to
 * auth.email() (the 0001/0002 identity precedent).
 */
export interface SupabaseNotificationPreferencesRow {
  user_id: string;
  village_key: string;
  push_enabled: boolean | null;
  team_queue_push: boolean | null;
  digest_enabled: boolean | null;
  updated_at: string | null;
}

/** The notification_preferences-table row this adapter writes (0009). */
export interface SupabaseNotificationPreferencesInsert {
  user_id: string;
  village_key: string;
  push_enabled: boolean;
  team_queue_push: boolean;
  digest_enabled: boolean;
  updated_at: string;
}

/** The notification_preferences columns a settings write changes (F-074). */
export type SupabaseNotificationPreferencesUpdate =
  Partial<SupabaseNotificationPreferencesInsert>;

/** The notification_preferences select-builder slice (F-074: getMy). */
export interface SupabaseNotificationPreferencesSelectQuery
  extends PromiseLike<{
    data: SupabaseNotificationPreferencesRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(
    column: string,
    value: string,
  ): SupabaseNotificationPreferencesSelectQuery;
}

/** The notification_preferences update-builder slice (F-074: updateMy). */
export interface SupabaseNotificationPreferencesUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(
    column: string,
    value: string,
  ): SupabaseNotificationPreferencesUpdateQuery;
}

/** The notification_preferences table slice (F-074): upsert-shaped. */
export interface SupabaseNotificationPreferencesTable {
  insert(row: SupabaseNotificationPreferencesInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseNotificationPreferencesSelectQuery;
  update(
    row: SupabaseNotificationPreferencesUpdate,
  ): SupabaseNotificationPreferencesUpdateQuery;
}

/**
 * The push_subscriptions-table row this adapter writes and reads (F-074;
 * migration 0009_notifications.sql). endpoint is UNIQUE — the adapter
 * resolves it before insert (refresh-instead-of-duplicate); user_agent is
 * advisory metadata (§7.7).
 */
export interface SupabasePushSubscriptionRow {
  id: string;
  user_id: string;
  village_key: string;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  user_agent: string | null;
  created_at: string | null;
}

/** The push_subscriptions-table row this adapter writes (0009). */
export interface SupabasePushSubscriptionInsert {
  id: string;
  user_id: string;
  village_key: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: string;
}

/** The push_subscriptions columns a re-registration refreshes (F-074). */
export type SupabasePushSubscriptionUpdate =
  Partial<SupabasePushSubscriptionInsert>;

/** The push_subscriptions select-builder slice (F-074: listMy/get-by-endpoint). */
export interface SupabasePushSubscriptionsSelectQuery
  extends PromiseLike<{
    data: SupabasePushSubscriptionRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(
    column: string,
    value: string,
  ): SupabasePushSubscriptionsSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabasePushSubscriptionsSelectQuery;
}

/** The push_subscriptions update-builder slice (F-074: key refresh). */
export interface SupabasePushSubscriptionsUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabasePushSubscriptionsUpdateQuery;
}

/** The push_subscriptions delete-builder slice (F-074: unsubscribe). */
export interface SupabasePushSubscriptionsDeleteQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabasePushSubscriptionsDeleteQuery;
}

/**
 * The push_subscriptions table slice: insert + select + update + delete —
 * delete backs unsubscribe (F-074 deliverable 1), the one sanctioned
 * deletion in the schema, scoped owner-only by the migration's policy.
 */
export interface SupabasePushSubscriptionsTable {
  insert(row: SupabasePushSubscriptionInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabasePushSubscriptionsSelectQuery;
  update(row: SupabasePushSubscriptionUpdate): SupabasePushSubscriptionsUpdateQuery;
  delete(): SupabasePushSubscriptionsDeleteQuery;
}

/**
 * The map_overlays-table row this adapter writes and reads (F-047;
 * migration 0005_map_overlays.sql). bounds is jsonb
 * {south, west, north, east}; image_ref is the storage path in the
 * map-overlays bucket (resolved to a signed URL on read, below).
 */
export interface SupabaseOverlayRow {
  id: string;
  village_key: string;
  image_ref: string | null;
  mime: string | null;
  filename: string | null;
  bounds: GroundworkOverlayBounds | null;
  opacity: number | null;
  visible: boolean | null;
  uploaded_by: string | null;
  uploaded_at: string | null;
  edited_by: string | null;
  edited_at: string | null;
}

/** The map_overlays-table row this adapter writes (migration 0005). */
export interface SupabaseOverlayInsert {
  id: string;
  village_key: string;
  image_ref: string;
  mime: string;
  filename: string;
  bounds: GroundworkOverlayBounds;
  opacity: number;
  visible: boolean;
  uploaded_by: string;
  uploaded_at: string;
  edited_by: string | null;
  edited_at: string | null;
}

/** The map_overlays columns an overlay edit writes (F-047). */
export type SupabaseOverlayUpdate = Partial<SupabaseOverlayInsert>;

/** The map_overlays select-builder slice (F-047: getOverlay). */
export interface SupabaseOverlaysSelectQuery
  extends PromiseLike<{
    data: SupabaseOverlayRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabaseOverlaysSelectQuery;
  limit(count: number): SupabaseOverlaysSelectQuery;
}

/** The map_overlays update-builder slice (F-047: updateOverlay). */
export interface SupabaseOverlaysUpdateQuery
  extends PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabaseOverlaysUpdateQuery;
}

/**
 * The map_overlays table slice: insert + select + update — there is
 * deliberately NO delete anywhere in the adapter (§7.17: an upload replaces
 * the previous record, never a row deletion).
 */
export interface SupabaseOverlaysTable {
  insert(row: SupabaseOverlayInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseOverlaysSelectQuery;
  update(row: SupabaseOverlayUpdate): SupabaseOverlaysUpdateQuery;
}

/** The slice of supabase-js Storage this adapter uses (photo upload, F-007). */
export interface SupabaseStorageBucket {
  upload(
    path: string,
    body: Uint8Array,
    options?: { contentType?: string; upsert?: boolean },
  ): Promise<{
    data: { path: string } | null;
    error: SupabaseAuthErrorLike | null;
  }>;
  /**
   * Signed-URL read (F-047): the map-overlays bucket stays PRIVATE (it may
   * show villa numbers), so the adapter resolves the stored path to a
   * short-lived URL at read time; the seam record's imageRef carries it.
   */
  createSignedUrl(
    path: string,
    expiresIn: number,
  ): Promise<{
    data: { signedUrl: string } | null;
    error: SupabaseAuthErrorLike | null;
  }>;
}

export interface SupabaseStorageClient {
  from(bucket: string): SupabaseStorageBucket;
}

/**
 * The full structural client: auth (above) plus the PostgREST and Storage
 * slices the task methods use (F-007, F-021). The real supabase-js client
 * satisfies this shape. The task_events overload precedes the string one so
 * it wins overload resolution.
 */
export interface SupabaseDataClient extends SupabaseAuthClient {
  from(table: "task_events"): SupabaseTaskEventsTable;
  from(table: "zones"): SupabaseZonesTable;
  from(table: "schedules"): SupabaseSchedulesTable;
  from(table: "proposals"): SupabaseProposalsTable;
  from(table: "map_overlays"): SupabaseOverlaysTable;
  from(table: "notification_preferences"): SupabaseNotificationPreferencesTable;
  from(table: "push_subscriptions"): SupabasePushSubscriptionsTable;
  from(table: string): SupabaseTasksTable;
  storage: SupabaseStorageClient;
}
