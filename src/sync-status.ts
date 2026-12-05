import type { GroundworkOutboxRecord } from "./data/types";

/**
 * Pending-sync read model (F-036): pure logic over the outbox records the
 * offline seam exposes (data.offline.listRecords), shared by the SyncStatus
 * panel and the capture/recent markers. Records not yet in a resolved state
 * — pending + failed, exactly the seam's LOCAL_AUTHORITATIVE_OUTBOX_STATES —
 * are "waiting to sync"; failed records additionally surface a visible
 * marker plus the affected tasks (§7.9: the worker must see what is queued
 * and what has synced). Pure module, node-testable (F-029's scoping rule).
 */

/** How often the pending-sync UI re-reads the outbox (see SyncStatus). */
export const SYNC_POLL_MS = 1000;

/** The offline queued-capture confirmation line (F-036 deliverable 2);
 * exact text asserted in the unit tests and the E2E scenario. */
export const OFFLINE_QUEUED_NOTICE =
  "Saved on this device — will sync when back online.";

/** F-033's locally-authoritative (unresolved) states: pending + failed. */
export function isUnresolvedOutboxRecord(
  record: GroundworkOutboxRecord,
): boolean {
  return record.state === "pending" || record.state === "failed";
}

/** The task an outbox record refers to (all three payload kinds carry one). */
export function outboxTaskId(record: GroundworkOutboxRecord): string {
  const payload = record.payload;
  if ("task" in payload) return payload.task.id;
  if ("event" in payload) return payload.event.taskId;
  return payload.taskId;
}

/** The best human label the record carries for its task: the description
 * when the payload has the full task, the post-transition task likewise,
 * otherwise the plain task id (photo-attach records carry no description). */
export function outboxTaskLabel(record: GroundworkOutboxRecord): string {
  const payload = record.payload;
  if ("task" in payload) return payload.task.description;
  if ("event" in payload) return payload.taskAfter.description;
  return payload.taskId;
}

/** One affected task for the failed list (grouped by id, enqueue order). */
export interface SyncFailedTask {
  id: string;
  label: string;
}

/** A pending-sync snapshot (F-036): connectivity plus the unresolved
 * counts over one listRecords() read. */
export interface SyncStatusSnapshot {
  online: boolean;
  /** Unresolved records (pending + failed): the waiting-to-sync count. */
  waiting: number;
  /** How many of those are parked as failed. */
  failed: number;
  /** Affected tasks among the failed records, first-seen order. */
  failedTasks: SyncFailedTask[];
}

/** True when two snapshots would render identically: the poll's bail-out
 * (SyncStatus's useSyncStatus) so an unchanged outbox read keeps the
 * previous state reference and React skips the render — every live screen
 * polls on the 1s timer, and a re-render per tick per screen is churn with
 * no DOM change (the F-036 poll contract is untouched; only the redundant
 * render goes). */
export function sameSnapshot(
  a: SyncStatusSnapshot,
  b: SyncStatusSnapshot,
): boolean {
  if (a.online !== b.online || a.waiting !== b.waiting || a.failed !== b.failed) {
    return false;
  }
  if (a.failedTasks.length !== b.failedTasks.length) return false;
  return a.failedTasks.every(
    (task, i) =>
      task.id === b.failedTasks[i]?.id && task.label === b.failedTasks[i]?.label,
  );
}

/** Counts the unresolved records and groups the failed ones by task. */
export function summarizeOutbox(
  online: boolean,
  records: readonly GroundworkOutboxRecord[],
): SyncStatusSnapshot {
  let waiting = 0;
  let failed = 0;
  const failedTasks = new Map<string, SyncFailedTask>();
  for (const record of records) {
    if (!isUnresolvedOutboxRecord(record)) continue;
    waiting += 1;
    if (record.state !== "failed") continue;
    failed += 1;
    const id = outboxTaskId(record);
    if (!failedTasks.has(id)) {
      failedTasks.set(id, { id, label: outboxTaskLabel(record) });
    }
  }
  return { online, waiting, failed, failedTasks: [...failedTasks.values()] };
}

/** Task ids with at least one unresolved record (the recent-list marker). */
export function unresolvedTaskIds(
  records: readonly GroundworkOutboxRecord[],
): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (isUnresolvedOutboxRecord(record)) ids.add(outboxTaskId(record));
  }
  return ids;
}

/** "1 task waiting to sync" / "3 tasks waiting to sync". */
export function formatWaitingToSync(waiting: number): string {
  return `${waiting} ${waiting === 1 ? "task" : "tasks"} waiting to sync`;
}
