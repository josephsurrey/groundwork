import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as supabaseModule from "./supabase";

// F-041 verification guard (PROP-23): the supabase adapter seam split.
// src/data/supabase.ts (2,178 lines at the pre-branch HEAD) was split along
// its client/tasks/outbox seams into seven modules under src/data/. These
// guards pin the invariants the spec made contractual so drift fails loudly:
//
//   * src/data/index.ts remains the ONLY public surface — no file outside
//     src/data/** may import the new supabase-* modules directly (AC 1).
//     A future "shortcut" import from a UI component would silently couple
//     screens to adapter internals and churn on the next split;
//   * the line budget holds: every non-test src module is <= 700 lines
//     (eslint max-lines, eslint.config.js) except files carrying a dated
//     `eslint-disable max-lines -- <reason>` allowance (AC 2). The current
//     over-budget set is frozen so a file that grows past the budget fails
//     here even if someone weakens the eslint config;
//   * the split layout exists (seven seam modules + the composition root);
//   * the export sets of the public barrel (src/data/index.ts) and the
//     compat re-export surface (src/data/supabase.ts) are exactly the
//     pre-split sets (deliverable 4: export diff expected EMPTY) — a
//     dropped re-export would break the historical "./supabase" import
//     path (colocated suites, sim-backend) at compile time, but a silently
//     ADDED one would widen the surface nobody agreed to widen.
//
// All paths are relative to the repo root (vitest runs with cwd = the
// package root) and stay within the node surface declared in
// src/node-builtins.d.ts. All assertions are on file text and directory
// listings — no image or PDF file is read by these tests (text-only
// working agreement).

const read = (relativePath: string): string =>
  readFileSync(relativePath, "utf8");

/** Every *.ts(x) file under src/**, forward-slash relative. */
function walkSrcFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(child);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        found.push(child);
      }
    }
  };
  walk("src");
  return found.sort();
}

const SRC_FILES = walkSrcFiles();
const NON_TEST_SRC_FILES = SRC_FILES.filter((f) => !/\.test\.(ts|tsx)$/.test(f));
const OUTSIDE_DATA_FILES = SRC_FILES.filter((f) => !f.startsWith("src/data/"));

// The seven seam modules of the F-041 split (plus the composition root that
// stays in supabase.ts because src/migrations-guard.test.ts pins the sync
// backend's `.upload(...upsert: true)` against THAT file's text).
const SPLIT_MODULES = [
  "src/data/supabase-auth.ts",
  "src/data/supabase-client.ts",
  "src/data/supabase-local-model.ts",
  "src/data/supabase-rows.ts",
  "src/data/supabase-task-rows.ts",
  "src/data/supabase-task-transitions.ts",
  "src/data/supabase-tasks.ts",
];

const MAX_LINES_BUDGET = 700;

// Deliverable 4 / AC 5: the export sets are the pre-split sets, verified
// name-identical against `git show devteam/main:src/data/{index,supabase}.ts`
// during F-041 verification (68 = 68 and 19 = 19; only kind annotations
// differ: interface -> type / function -> value, inherent to re-exporting).
const EXPECTED_INDEX_EXPORTS = [
  "createDataLayer",
  "data",
  "DataProviderConfig",
  "DataProviderName",
  "DEFAULT_VILLAGE_KEY",
  "GROUNDWORK_ROLES",
  "GROUNDWORK_TASK_EVENT_TYPES",
  "GROUNDWORK_TASK_STATUSES",
  "GROUNDWORK_TASK_TEAMS",
  "GroundworkAccounts",
  "GroundworkAuth",
  "GroundworkCompleteTaskInput",
  "GroundworkConnectivity",
  "GroundworkCreateAccountResult",
  "GroundworkCreateTaskOutboxPayload",
  "GroundworkCreateTaskResult",
  "GroundworkData",
  "GroundworkFlushResult",
  "GroundworkLifecycleEventOutboxPayload",
  "GroundworkListAccountsResult",
  "GroundworkListQueuesResult",
  "GroundworkListRecentTasksResult",
  "GroundworkListTaskEventsResult",
  "GroundworkManualConnectivity",
  "GroundworkNewAccount",
  "GroundworkNewTask",
  "GroundworkNewTaskPhoto",
  "GroundworkOffline",
  "GroundworkOutboxBlobRef",
  "GroundworkOutboxKind",
  "GroundworkOutboxPayload",
  "GroundworkOutboxRecord",
  "GroundworkOutboxState",
  "GroundworkPhotoAttachOutboxPayload",
  "GroundworkRole",
  "GroundworkSession",
  "GroundworkSetAccountEnabledResult",
  "GroundworkSignInResult",
  "GroundworkStoredBlob",
  "GroundworkStoredTask",
  "GroundworkStoredTaskEvent",
  "GroundworkTask",
  "GroundworkTaskEvent",
  "GroundworkTaskEventPayload",
  "GroundworkTaskEventType",
  "GroundworkTaskLocation",
  "GroundworkTaskLocationSource",
  "GroundworkTaskQueueFilter",
  "GroundworkTaskResident",
  "GroundworkTasks",
  "GroundworkTaskStatus",
  "GroundworkTaskTagUpdate",
  "GroundworkTaskTeam",
  "GroundworkTaskTransitionResult",
  "GroundworkUpdateZoneResult",
  "GroundworkUser",
  "GroundworkZone",
  "GroundworkZoneKind",
  "GroundworkZonePoint",
  "GroundworkZoneUpdate",
  "GroundworkZones",
  "GroundworkCreateZoneResult",
  "GroundworkGetZoneResult",
  "GroundworkListZonesResult",
  "GroundworkNewZone",
  "GroundworkRetireZoneResult",
  // F-047 (2026-12-03): the map-overlay seam's types/constants/validators
  // join the public barrel (the zone-types re-export precedent, F-045).
  "GroundworkGetOverlayResult",
  "GroundworkMapOverlay",
  "GroundworkNewOverlay",
  "GroundworkOverlayBounds",
  "GroundworkOverlayUpdate",
  "GroundworkOverlays",
  "GroundworkUpdateOverlayResult",
  "GroundworkUploadOverlayResult",
  "OVERLAY_DEFAULT_OPACITY",
  "OVERLAY_MIME_ALLOWLIST",
  "OVERLAY_MIME_MESSAGE",
  "OVERLAY_SCALE_STEP",
  "OVERLAY_TRACING_OPACITY",
  "validateNewOverlay",
  "validateOverlayUpdate",
  "OfflineStore",
  "resolveDataProviderName",
  "TASK_DESCRIPTION_MAX_LENGTH",
  "TASK_LOCATION_NOTE_MAX_LENGTH",
  "TASK_PHOTO_MAX_COUNT",
  "TASK_PHOTO_MIME_ALLOWLIST",
  "TASK_RESIDENT_FIELD_MAX_LENGTH",
  "TASK_SPECIALTY_TAG_MAX_COUNT",
  "TASK_SPECIALTY_TAG_MAX_LENGTH",
  "validateCompleteTask",
  "validateNewTask",
  "validateTaskPhotos",
  "validateTaskTags",
  "validateNewZone",
  "validateZoneUpdate",
  "ZONE_NAME_MAX_LENGTH",
  "ZONE_PIN_POINTS",
  "ZONE_POLYGON_MIN_POINTS",
  "GROUNDWORK_ZONE_KINDS",
  // F-062 (2026-12-05): the schedule seam's types/constants/validators and
  // the expansion engine join the public barrel (the zone/overlay
  // re-export precedent, F-045/F-047).
  "GROUNDWORK_SCHEDULE_WEEKDAYS",
  "SCHEDULE_INTERVAL_MAX_WEEKS",
  "SCHEDULE_INTERVAL_MIN_WEEKS",
  "SCHEDULE_TITLE_MAX_LENGTH",
  "GroundworkCreateScheduleResult",
  "GroundworkGetScheduleResult",
  "GroundworkListSchedulesResult",
  "GroundworkNewSchedule",
  "GroundworkRetireScheduleResult",
  "GroundworkRunScheduleGenerationResult",
  "GroundworkSchedule",
  "GroundworkScheduleGenerationInput",
  "GroundworkScheduleInstance",
  "GroundworkScheduleUpdate",
  "GroundworkScheduleWeekday",
  "GroundworkSchedules",
  "expandSchedule",
  "validateNewSchedule",
  "validateScheduleGeneration",
  "validateScheduleUpdate",
  // F-064 (2026-12-05): the member-proposal seam's types/constants join
  // the public barrel (the schedule-types re-export precedent, F-062).
  "GroundworkCreateProposalResult",
  "GroundworkDecideProposalResult",
  "GroundworkListProposalsResult",
  "GroundworkNewProposal",
  "GroundworkProposal",
  "GroundworkProposalKind",
  "GroundworkProposalPayload",
  "GroundworkProposalStatus",
  "GroundworkProposals",
  "PROPOSAL_REASON_MAX_LENGTH",
  // F-074 (2026-12-09): the notification seam's types/constants/validators
  // join the public barrel (the proposal-types re-export precedent, F-064).
  "GroundworkDeletePushSubscriptionResult",
  // F-077 (2026-12-12): the digest report/send types join the public
  // barrel (the F-074 notification-types re-export precedent).
  "GroundworkDigestRecipientOutcome",
  "GroundworkDigestReport",
  "GroundworkSendTestDigestResult",
  "GroundworkGetNotificationPreferencesResult",
  "GroundworkListPushSubscriptionsResult",
  "GroundworkNewPushSubscription",
  "GroundworkNotificationPreferences",
  "GroundworkNotificationPreferencesUpdate",
  "GroundworkNotifications",
  "GroundworkPushSubscription",
  "GroundworkSavePushSubscriptionResult",
  "GroundworkUpdateNotificationPreferencesResult",
  "PUSH_ENDPOINT_MAX_LENGTH",
  "PUSH_KEY_MAX_LENGTH",
  "USER_AGENT_MAX_LENGTH",
  "validateNewPushSubscription",
  "validateNotificationPreferencesUpdate",
].sort();

// supabase.ts: 15 type re-exports + SupabaseAdapterDeps + createSupabaseData
// (the two value re-exports taskPhotoPath/completedPhotoPath are pinned at
// runtime below — `export type` cannot carry them, so the runtime keys ARE
// the regression pin for the value half of the barrel).
const EXPECTED_SUPABASE_TYPE_EXPORTS = [
  "SupabaseAuthClient",
  "SupabaseAuthSession",
  "SupabaseDataClient",
  "SupabaseStorageBucket",
  "SupabaseStorageClient",
  "SupabaseTaskEventRow",
  "SupabaseTaskEventsInsert",
  "SupabaseTaskEventsSelectQuery",
  "SupabaseTaskEventsTable",
  "SupabaseTaskRow",
  "SupabaseTasksInsert",
  "SupabaseTasksSelectQuery",
  "SupabaseTasksTable",
  "SupabaseTasksUpdate",
  "SupabaseTasksUpdateQuery",
].sort();

function exportedNames(text: string): string[] {
  const names = new Set<string>();
  const add = (raw: string): void => {
    const name = raw.trim();
    if (name) names.add(name); // trailing commas yield empty fragments
  };
  for (const m of text.matchAll(/export\s+type\s*\{([^}]*)\}/g))
    m[1].split(",").forEach(add);
  for (const m of text.matchAll(/export\s*\{([^}]*)\}\s*from/g))
    m[1].split(",").forEach(add);
  for (const m of text.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g))
    add(m[1]);
  for (const m of text.matchAll(/export\s+const\s+(\w+)/g)) add(m[1]);
  for (const m of text.matchAll(/export\s+interface\s+(\w+)/g)) add(m[1]);
  for (const m of text.matchAll(/export\s+type\s+(\w+)\s*=/g)) add(m[1]);
  for (const m of text.matchAll(/export\s+class\s+(\w+)/g)) add(m[1]);
  return [...names].sort();
}

describe("supabase seam split invariants (F-041, PROP-23)", () => {
  it("the seven split modules exist under src/data/", () => {
    for (const module of SPLIT_MODULES) {
      expect(() => read(module), `${module} must exist`).not.toThrow();
    }
  });

  it("no file outside src/data/** imports a split module directly (AC 1: index.ts is the only public surface)", () => {
    const violations: string[] = [];
    for (const file of OUTSIDE_DATA_FILES) {
      const text = read(file);
      if (/(?:\bfrom\b|\bimport\b)\s*\(?\s*["'][^"']*supabase-/.test(text)) {
        violations.push(file);
      }
    }
    expect(violations, `direct imports of the split modules outside src/data/**: ${violations.join(", ")}`).toEqual([]);
  });

  it("src/data/index.ts imports only the two providers and the shared types (no split-module shortcut)", () => {
    const indexText = read("src/data/index.ts");
    const specifiers = [...indexText.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)]
      .map((m) => m[1])
      .filter((s) => s.startsWith("."));
    // F-045 (2026-12-03): "./zone-validation" joins task-validation as an
    // allowed shared-module import — the zones seam's validators are
    // re-exported from the public barrel like the task ones. F-047
    // (2026-12-03): "./overlay-validation" joins them for the map-overlay
    // seam's validators (same pattern, same reasons). F-062 (2026-12-05):
    // the schedule seam's types/validators and the expansion engine join
    // them (same pattern, same reasons). F-064 (2026-12-05): the proposal
    // seam's types join them (same pattern, same reasons). F-074
    // (2026-12-09): the notification seam's types/validators join them
    // (same pattern, same reasons).
    expect([...new Set(specifiers)].sort()).toEqual([
      "./notification-types",
      "./notification-validation",
      "./overlay-validation",
      "./proposal-types",
      "./schedule-expansion",
      "./schedule-types",
      "./schedule-validation",
      "./stub",
      "./supabase",
      "./task-validation",
      "./types",
      "./zone-validation",
    ]);
  });

  it("the eslint max-lines guard is configured: error, max 700, over src/**/*.ts(x), excluding test files (AC 2)", () => {
    const config = read("eslint.config.js");
    expect(config).toMatch(/"max-lines":\s*\["error",\s*\{\s*max:\s*700\s*\}\]/);
    expect(config).toMatch(/files:\s*\["src\/\*\*\/\*\.\{ts,tsx\}"\]/);
    expect(config).toMatch(/ignores:\s*\["src\/\*\*\/\*\.test\.ts",\s*"src\/\*\*\/\*\.test\.tsx"\]/);
  });

  it("every non-test src module is <= 700 lines, except files carrying a dated max-lines allowance (AC 2)", () => {
    const overBudget: string[] = [];
    const withoutDatedAllowance: string[] = [];
    for (const file of NON_TEST_SRC_FILES) {
      const lines = read(file).split(/\r?\n/).length;
      if (lines <= MAX_LINES_BUDGET) continue;
      overBudget.push(file);
      const text = read(file);
      const hasAllowance = /\/\*\s*eslint-disable\s+max-lines\s+--/.test(text);
      const dated = /\b20\d{2}-\d{2}-\d{2}\b/.test(text);
      if (!hasAllowance || !dated) withoutDatedAllowance.push(file);
    }
    expect(withoutDatedAllowance, `over-budget files without a dated allowance: ${withoutDatedAllowance.join(", ")}`).toEqual([]);
    // Frozen over-budget set: empty since F-059 (PROP-39, 2026-12-05) split
    // the stub provider along the identity/auth and task seams and lifted
    // F-041's dated max-lines allowance. A file appearing here means
    // something grew past the budget — add a dated allowance deliberately or
    // split the file.
    expect(overBudget).toEqual([]);
  });

  it("src/data/index.ts's export set is exactly the pre-split set (deliverable 4: export diff EMPTY)", () => {
    expect(exportedNames(read("src/data/index.ts"))).toEqual(EXPECTED_INDEX_EXPORTS);
  });

  it("src/data/supabase.ts's export set is exactly the pre-split set (the compat barrel keeps the historical ./supabase path whole)", () => {
    const supabaseText = read("src/data/supabase.ts");
    const names = exportedNames(supabaseText);
    // Runtime values first (the re-export that sim-backend.ts depends on):
    expect(Object.keys(supabaseModule).sort()).toEqual([
      "completedPhotoPath",
      "createSupabaseData",
      "taskPhotoPath",
    ]);
    // Then the full static set: the 15 type re-exports, the 2 value
    // re-exports, SupabaseAdapterDeps, and createSupabaseData — 19 names,
    // exactly the pre-split supabase.ts export set.
    expect(names).toEqual(
      [
        ...EXPECTED_SUPABASE_TYPE_EXPORTS,
        "completedPhotoPath",
        "taskPhotoPath",
        "SupabaseAdapterDeps",
        "createSupabaseData",
      ].sort(),
    );
  });
});
