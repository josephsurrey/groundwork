// F-067 rework: the poll bail-out's pure comparator. useSyncStatus's 1s
// poll (F-036) re-reads the outbox on every live screen; before the bail-out
// each read produced a fresh snapshot object and a React re-render even when
// nothing had changed — per-screen per-tick churn with no DOM change. The
// comparator keeps the previous state reference (React's identical-reference
// bail-out) whenever the two snapshots would render identically. Pinned pure
// (node-default classification, no jsdom pragma — the F-029 guard's
// environment set is untouched): online flip, waiting/failed counts, the
// failed list's ids+labels and order, and the empty-list case.

import { describe, expect, it } from "vitest";
import { sameSnapshot, summarizeOutbox } from "./sync-status";
import type { GroundworkOutboxRecord } from "./data/types";

/** A minimal unresolved record — only state/payload/task id are read. */
function record(
  state: "pending" | "failed",
  taskId: string,
  description?: string,
): GroundworkOutboxRecord {
  return {
    id: `outbox-${taskId}-${state}`,
    kind: "task-create",
    state,
    payload: {
      task: {
        id: taskId,
        description: description ?? `Task ${taskId}`,
      } as never,
    },
  } as never;
}

const ONLINE_EMPTY = summarizeOutbox(true, []);

describe("sameSnapshot (the SyncStatus poll bail-out)", () => {
  it("two summaries of the same empty outbox are the same snapshot", () => {
    expect(sameSnapshot(ONLINE_EMPTY, summarizeOutbox(true, []))).toBe(true);
  });

  it("a connectivity flip is never the same snapshot", () => {
    expect(sameSnapshot(ONLINE_EMPTY, summarizeOutbox(false, []))).toBe(false);
  });

  it("a new pending record changes the waiting count", () => {
    const pending = [record("pending", "task-1")];
    expect(sameSnapshot(ONLINE_EMPTY, summarizeOutbox(true, pending))).toBe(
      false,
    );
  });

  it("a resolved record returning the outbox to empty is again the same", () => {
    const done = [
      {
        ...record("pending", "task-1"),
        state: "synced",
      } as GroundworkOutboxRecord,
    ];
    expect(sameSnapshot(ONLINE_EMPTY, summarizeOutbox(true, done))).toBe(true);
  });

  it("failed counts and the failed-task list (ids, labels, order) compare", () => {
    const failed = [
      record("failed", "task-1", "Rose bed pruning"),
      record("failed", "task-2", "Hedge trim"),
    ];
    const snapshot = summarizeOutbox(true, failed);
    expect(sameSnapshot(snapshot, summarizeOutbox(true, failed))).toBe(true);
    expect(
      sameSnapshot(
        snapshot,
        summarizeOutbox(true, [failed[0], record("failed", "task-3")]),
      ),
    ).toBe(false);
    expect(
      sameSnapshot(snapshot, summarizeOutbox(true, [failed[1], failed[0]])),
    ).toBe(false);
    expect(
      sameSnapshot(
        snapshot,
        summarizeOutbox(true, [
          record("failed", "task-1", "Rose bed pruning (edited)"),
          failed[1],
        ]),
      ),
    ).toBe(false);
  });

  it("an equal snapshot lets React bail out: the poll keeps the previous reference", () => {
    // The bail-out contract itself: the component keeps the previous state
    // reference when sameSnapshot(prev, next) — pinned via the pure
    // comparator; React skips the render on an identical reference.
    const prev = summarizeOutbox(true, [record("pending", "task-1")]);
    const next = summarizeOutbox(true, [record("pending", "task-1")]);
    expect(sameSnapshot(prev, next)).toBe(true);
  });
});
