import { createSupabaseData } from "./supabase";
import { createStubData } from "./stub";
import type { DataProviderConfig, GroundworkData } from "./types";

export type {
  DataProviderConfig,
  GroundworkAccounts,
  GroundworkAuth,
  GroundworkCompleteTaskInput,
  GroundworkConnectivity,
  GroundworkCreateAccountResult,
  GroundworkCreateTaskOutboxPayload,
  GroundworkCreateTaskResult,
  GroundworkCreateZoneResult,
  GroundworkData,
  GroundworkFlushResult,
  GroundworkGetZoneResult,
  GroundworkLifecycleEventOutboxPayload,
  GroundworkListAccountsResult,
  GroundworkListQueuesResult,
  GroundworkListRecentTasksResult,
  GroundworkListTaskEventsResult,
  GroundworkListZonesResult,
  GroundworkManualConnectivity,
  GroundworkNewAccount,
  GroundworkNewTask,
  GroundworkNewTaskPhoto,
  GroundworkNewZone,
  GroundworkGetOverlayResult,
  GroundworkMapOverlay,
  GroundworkNewOverlay,
  GroundworkOffline,
  GroundworkOutboxBlobRef,
  GroundworkOutboxKind,
  GroundworkOutboxPayload,
  GroundworkOutboxRecord,
  GroundworkOutboxState,
  GroundworkOverlayBounds,
  GroundworkOverlayUpdate,
  GroundworkOverlays,
  GroundworkPhotoAttachOutboxPayload,
  GroundworkRetireZoneResult,
  GroundworkRole,
  GroundworkSession,
  GroundworkSetAccountEnabledResult,
  GroundworkSignInResult,
  GroundworkStoredBlob,
  GroundworkStoredTask,
  GroundworkStoredTaskEvent,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskEventType,
  GroundworkTaskLocation,
  GroundworkTaskLocationSource,
  GroundworkTaskQueueFilter,
  GroundworkTaskResident,
  GroundworkTaskStatus,
  GroundworkTaskTagUpdate,
  GroundworkTaskTeam,
  GroundworkTaskTransitionResult,
  GroundworkTasks,
  GroundworkUpdateOverlayResult,
  GroundworkUpdateZoneResult,
  GroundworkUploadOverlayResult,
  GroundworkUser,
  GroundworkZone,
  GroundworkZoneKind,
  GroundworkZonePoint,
  GroundworkZoneUpdate,
  GroundworkZones,
  OfflineStore,
} from "./types";
export {
  DEFAULT_VILLAGE_KEY,
  GROUNDWORK_ROLES,
  GROUNDWORK_TASK_EVENT_TYPES,
  GROUNDWORK_TASK_STATUSES,
  GROUNDWORK_TASK_TEAMS,
  GROUNDWORK_ZONE_KINDS,
  OVERLAY_DEFAULT_OPACITY,
  OVERLAY_MIME_ALLOWLIST,
  OVERLAY_MIME_MESSAGE,
  OVERLAY_SCALE_STEP,
  OVERLAY_TRACING_OPACITY,
} from "./types";
export {
  validateNewOverlay,
  validateOverlayUpdate,
} from "./overlay-validation";
export {
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_LOCATION_NOTE_MAX_LENGTH,
  TASK_PHOTO_MAX_COUNT,
  TASK_PHOTO_MIME_ALLOWLIST,
  TASK_RESIDENT_FIELD_MAX_LENGTH,
  TASK_SPECIALTY_TAG_MAX_COUNT,
  TASK_SPECIALTY_TAG_MAX_LENGTH,
  validateCompleteTask,
  validateNewTask,
  validateTaskPhotos,
  validateTaskTags,
} from "./task-validation";
export {
  ZONE_NAME_MAX_LENGTH,
  ZONE_PIN_POINTS,
  ZONE_POLYGON_MIN_POINTS,
  validateNewZone,
  validateZoneUpdate,
} from "./zone-validation";

/**
 * §8/M6 schedules (F-062): the seam types live in schedule-types.ts (the
 * 700-line module budget, F-041) and are re-exported here so the barrel
 * stays the one import path for every seam type, like the zone/overlay
 * validators are.
 */
export type {
  GroundworkCreateScheduleResult,
  GroundworkGetScheduleResult,
  GroundworkListSchedulesResult,
  GroundworkNewSchedule,
  GroundworkRetireScheduleResult,
  GroundworkRunScheduleGenerationResult,
  GroundworkSchedule,
  GroundworkScheduleGenerationInput,
  GroundworkScheduleInstance,
  GroundworkScheduleUpdate,
  GroundworkScheduleWeekday,
  GroundworkSchedules,
} from "./schedule-types";
export {
  GROUNDWORK_SCHEDULE_WEEKDAYS,
  SCHEDULE_INTERVAL_MAX_WEEKS,
  SCHEDULE_INTERVAL_MIN_WEEKS,
  SCHEDULE_TITLE_MAX_LENGTH,
} from "./schedule-types";
export { expandSchedule } from "./schedule-expansion";
export {
  validateNewSchedule,
  validateScheduleGeneration,
  validateScheduleUpdate,
} from "./schedule-validation";

/**
 * §8/M6 proposals (F-064): the seam types live in proposal-types.ts (the
 * 700-line module budget, F-041) and are re-exported here so the barrel
 * stays the one import path for every seam type, like the schedule types
 * are.
 */
export type {
  GroundworkCreateProposalResult,
  GroundworkDecideProposalResult,
  GroundworkListProposalsResult,
  GroundworkNewProposal,
  GroundworkProposal,
  GroundworkProposalKind,
  GroundworkProposalPayload,
  GroundworkProposalStatus,
  GroundworkProposals,
} from "./proposal-types";
export { PROPOSAL_REASON_MAX_LENGTH } from "./proposal-types";

/**
 * §8/M7 notifications (F-074): the seam types live in notification-types.ts
 * (the 700-line module budget, F-041) and are re-exported here so the barrel
 * stays the one import path for every seam type, like the schedule/proposal
 * types are.
 */
export type {
  GroundworkDeletePushSubscriptionResult,
  GroundworkDigestRecipientOutcome,
  GroundworkDigestReport,
  GroundworkGetNotificationPreferencesResult,
  GroundworkListPushSubscriptionsResult,
  GroundworkNewPushSubscription,
  GroundworkNotificationPreferences,
  GroundworkNotificationPreferencesUpdate,
  GroundworkNotifications,
  GroundworkPushSubscription,
  GroundworkSavePushSubscriptionResult,
  GroundworkSendTestDigestResult,
  GroundworkUpdateNotificationPreferencesResult,
} from "./notification-types";
export {
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_KEY_MAX_LENGTH,
  USER_AGENT_MAX_LENGTH,
  validateNewPushSubscription,
  validateNotificationPreferencesUpdate,
} from "./notification-validation";

export type DataProviderName = "stub" | "supabase";

/**
 * Supabase is selected only when BOTH env values are present (F-001 spec);
 * anything else — including the E2E harness setting only GROUNDWORK_DATA_URL
 * — resolves to the deterministic stub.
 */
export function resolveDataProviderName(
  config: DataProviderConfig,
): DataProviderName {
  return config.supabaseUrl && config.supabaseAnonKey ? "supabase" : "stub";
}

export function createDataLayer(config: DataProviderConfig): GroundworkData {
  return resolveDataProviderName(config) === "supabase"
    ? createSupabaseData(config)
    : createStubData();
}

/**
 * The app's single data-layer instance, selected from Vite env at boot.
 * The stub ignores GROUNDWORK_DATA_URL for now (see types.ts), so the app
 * boots cleanly with or without it.
 */
export const data: GroundworkData = createDataLayer({
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
  supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
  backendUrl:
    import.meta.env.VITE_GROUNDWORK_DATA_URL ??
    import.meta.env.GROUNDWORK_DATA_URL,
});
