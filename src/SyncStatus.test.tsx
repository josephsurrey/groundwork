// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import CaptureScreen from "./CaptureScreen";
import RecentTasks from "./RecentTasks";
import SyncStatus from "./SyncStatus";
import {
  formatWaitingToSync,
  isUnresolvedOutboxRecord,
  OFFLINE_QUEUED_NOTICE,
  outboxTaskId,
  summarizeOutbox,
  unresolvedTaskIds,
} from "./sync-status";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
} from "./data/offline";
import type {
  GroundworkCreateTaskResult,
  GroundworkFlushResult,
  GroundworkOffline,
  GroundworkOutboxRecord,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTasks,
} from "./data/types";

afterEach(cleanup);

/** A persisted task with the F-036 displayed fields, overridable per test. */
function task(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-0001",
    villageKey: "default",
    description: "Clear fallen leaves from the walkway",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: "2026-11-30T09:05:00.000Z",
    ...overrides,
  };
}

/** The created event that rides in a create-task outbox payload (F-033). */
function createdEvent(taskRow: GroundworkTask): GroundworkTaskEvent {
  return {
    id: "event-0001",
    taskId: taskRow.id,
    type: "created",
    actorId: taskRow.createdBy,
    at: "2026-11-30T09:05:00.000Z",
    payload: { description: taskRow.description },
  };
}

const FLUSH_RESULT: GroundworkFlushResult = {
  ran: true,
  synced: 0,
  refused: 0,
  failed: 0,
  deferred: 0,
};

/** A manual offline seam double: deterministic connectivity, an in-memory
 * outbox (the seam's own unit-test implementation), and a recorded flush. */
function offlineDouble(online = true) {
  const store = createInMemoryOfflineStore();
  const outbox = createOutboxQueue(store);
  const connectivity = createManualConnectivity(online);
  const flush = vi.fn<GroundworkOffline["flush"]>(async () => ({
    ...FLUSH_RESULT,
  }));
  const offline: GroundworkOffline = {
    connectivity,
    listRecords: () => store.listOutboxRecords(),
    flush,
  };
  return { offline, outbox, connectivity, flush };
}

/** Queues one capture record through the real queue logic (F-033). */
async function seedCapture(
  double: ReturnType<typeof offlineDouble>,
  id: string,
  description = "Clear fallen leaves from the walkway",
): Promise<void> {
  const taskRow = task({ id, description });
  await double.outbox.enqueue({
    kind: "create-task",
    payload: { task: taskRow, createdEvent: createdEvent(taskRow) },
  });
}

/** --- Capture-screen doubles (F-011 fixture shape, kept local) --- */

function okTask(): GroundworkTask {
  return {
    id: "capture-test-1",
    villageKey: "default",
    description: "",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: new Date().toISOString(),
  };
}

function okResult(): GroundworkCreateTaskResult {
  return { ok: true, task: okTask() };
}

function mockTasks(result: GroundworkCreateTaskResult): GroundworkTasks {
  return {
    createTask: vi.fn<GroundworkTasks["createTask"]>(async () => result),
    listRecentTasks: vi.fn(),
    listQueues: vi.fn(),
    claimTask: vi.fn(),
    assignTask: vi.fn(),
    releaseTask: vi.fn(),
    completeTask: vi.fn(),
    updateTaskTags: vi.fn(),
    updateTaskZone: vi.fn(),
    listTaskEvents: vi.fn(),
  };
}

/** Deterministic codec double (F-009): no pixels involved anywhere. */
function fakeCodec() {
  return {
    decodeSize: vi.fn(async () => ({ width: 800, height: 600 })),
    encodeJpeg: vi.fn(async () => new Uint8Array(64)),
  };
}

function photoFile(): File {
  return new File([new Uint8Array(512)], "garden-bed.png", {
    type: "image/png",
  });
}

async function fillAndSubmit(
  tasks: GroundworkTasks,
  offline: GroundworkOffline,
): Promise<void> {
  render(
    <CaptureScreen tasks={tasks} offline={offline} photoCodec={fakeCodec()} />,
  );
  fireEvent.change(screen.getByLabelText("Description", { exact: true }), {
    target: { value: "Trim the hedge along the clubhouse path" },
  });
  fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
    target: { files: [photoFile()] },
  });
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", { name: "Capture task" }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
  await screen.findByTestId("capture-confirmation");
}

/** --- pure read-model helpers --- */

describe("sync-status read model (F-036)", () => {
  it("counts only unresolved records as waiting; failed ones surface tasks", () => {
    const captured = task({ id: "task-0001" });
    const claimed = task({ id: "task-0002", description: "Sweep the path" });
    const records: GroundworkOutboxRecord[] = [
      {
        id: "outbox-1",
        kind: "create-task",
        payload: { task: captured, createdEvent: createdEvent(captured) },
        state: "pending",
        attempts: 0,
        createdAt: "2026-11-30T09:05:00.000Z",
        seq: 1,
      },
      {
        id: "outbox-2",
        kind: "lifecycle-event",
        payload: {
          event: { ...createdEvent(claimed), id: "event-2", type: "claimed" as const, payload: { ownerId: "user-1" } },
          taskAfter: claimed,
        },
        state: "failed",
        attempts: 1,
        lastAttemptAt: "2026-11-30T09:06:00.000Z",
        lastError: "Network unreachable",
        createdAt: "2026-11-30T09:06:00.000Z",
        seq: 2,
      },
      {
        id: "outbox-3",
        kind: "create-task",
        payload: { task: captured, createdEvent: createdEvent(captured) },
        state: "synced",
        attempts: 1,
        createdAt: "2026-11-30T09:07:00.000Z",
        seq: 3,
      },
      {
        id: "outbox-4",
        kind: "create-task",
        payload: { task: captured, createdEvent: createdEvent(captured) },
        state: "refused",
        attempts: 1,
        createdAt: "2026-11-30T09:08:00.000Z",
        seq: 4,
      },
      {
        // A failed photo-attach record (F-033's third payload kind): no
        // description to show — the label falls back to the plain task id.
        id: "outbox-5",
        kind: "photo-attach",
        payload: { taskId: "task-0003", index: 0 },
        state: "failed",
        attempts: 1,
        lastAttemptAt: "2026-11-30T09:09:00.000Z",
        lastError: "Storage unavailable",
        createdAt: "2026-11-30T09:09:00.000Z",
        seq: 5,
      },
    ];

    const snapshot = summarizeOutbox(false, records);
    expect(snapshot.online).toBe(false);
    expect(snapshot.waiting).toBe(3);
    expect(snapshot.failed).toBe(2);
    // Failed tasks are grouped by id, first-seen (enqueue) order; the
    // photo-attach record labels its task with the plain id.
    expect(snapshot.failedTasks).toEqual([
      { id: "task-0002", label: "Sweep the path" },
      { id: "task-0003", label: "task-0003" },
    ]);

    // The unresolved set covers pending + failed, excludes synced/refused.
    const ids = unresolvedTaskIds(records);
    expect(ids.has("task-0001")).toBe(true);
    expect(ids.has("task-0002")).toBe(true);
    expect(ids.has("task-0003")).toBe(true);
    expect(ids.size).toBe(3);

    expect(isUnresolvedOutboxRecord(records[0])).toBe(true);
    expect(isUnresolvedOutboxRecord(records[2])).toBe(false);
    // All three payload kinds resolve to their task: create-task, lifecycle
    // event, and the photo-attach id-only fallback.
    expect(outboxTaskId(records[0])).toBe("task-0001");
    expect(outboxTaskId(records[1])).toBe("task-0002");
    expect(outboxTaskId(records[4])).toBe("task-0003");
  });

  it("formats the waiting-to-sync count (singular and plural)", () => {
    expect(formatWaitingToSync(1)).toBe("1 task waiting to sync");
    expect(formatWaitingToSync(3)).toBe("3 tasks waiting to sync");
  });

  it("the queued-capture notice is the asserted exact contract", () => {
    expect(OFFLINE_QUEUED_NOTICE).toBe(
      "Saved on this device — will sync when back online.",
    );
  });
});

/** --- the SyncStatus panel: the four indicator states + retry --- */

/** Generous finder/wait timeout for the two async-read tests (F-039): the
 * initial outbox read settles in a microtask, but under load the default 1s
 * can be exceeded before the settled re-render. */
const SETTLED_TIMEOUT_MS = 5_000;

describe("SyncStatus panel (F-036)", () => {
  it("online with an empty outbox: Online + all synced, role=status, retry disabled", async () => {
    const double = offlineDouble(true);
    render(<SyncStatus offline={double.offline} />);

    const panel = screen.getByTestId("sync-status");
    expect(panel.getAttribute("role")).toBe("status");

    const text = await screen.findByTestId("sync-status-text");
    expect(text.textContent).toContain("Online");
    expect(text.textContent).toContain("all changes synced");
    expect(text.textContent).not.toContain("waiting to sync");

    // Online with nothing pending: the manual retry is a deliberate no-op.
    expect((screen.getByTestId("sync-retry") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByTestId("sync-failed")).toBeNull();
  });

  it("offline with pending records: Offline + the waiting count, retry enabled", async () => {
    const double = offlineDouble(false);
    await act(() => seedCapture(double, "task-0001"));
    await act(() => seedCapture(double, "task-0002", "Sweep the gravel path"));
    render(<SyncStatus offline={double.offline} />);

    const text = await screen.findByTestId("sync-status-text");
    // The initial outbox read is async (F-036): findByTestId resolves on
    // element existence, which can still show the pre-read "all changes
    // synced." state — await the settled count (F-039 rider). The explicit
    // timeout matches the finders below: under load the settled re-render
    // can exceed the 1s default (gv-tester probe: a stalled read >1s fails
    // a default-timeout waitFor while a 5s one survives).
    await waitFor(
      () => expect(text.textContent).toContain("2 tasks waiting to sync"),
      { timeout: SETTLED_TIMEOUT_MS },
    );
    expect(text.textContent).toContain("Offline");
    expect(
      (screen.getByTestId("sync-retry") as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByTestId("sync-failed")).toBeNull();
  });

  it("failed records: visible marker + the affected tasks, still counted as waiting", async () => {
    const double = offlineDouble(false);
    await act(() => seedCapture(double, "task-0001"));
    const [record] = await double.offline.listRecords();
    await act(() => double.outbox.markFailed(record.id, "Network unreachable"));
    render(<SyncStatus offline={double.offline} />);

    const text = await screen.findByTestId("sync-status-text");
    // Same async initial read as above: await the settled count before
    // asserting (F-039 rider) — with the same explicit timeout, since the
    // settled re-render can exceed the 1s default under load.
    await waitFor(
      () => expect(text.textContent).toContain("1 task waiting to sync"),
      { timeout: SETTLED_TIMEOUT_MS },
    );

    // Under load the settled re-render can exceed the default 1s finder
    // timeout — find the failed markers with an explicitly generous one
    // (F-039 rider).
    expect(
      (
        await screen.findByTestId(
          "sync-failed-marker",
          {},
          { timeout: SETTLED_TIMEOUT_MS },
        )
      ).textContent,
    ).toContain("1 change failed to sync");
    const items = await screen.findAllByTestId(
      "sync-failed-task",
      {},
      { timeout: SETTLED_TIMEOUT_MS },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain(
      "Clear fallen leaves from the walkway",
    );
  });

  it("clicking Retry sync calls the manual flush hook with force and refreshes", async () => {
    const double = offlineDouble(false);
    await act(() => seedCapture(double, "task-0001"));
    render(<SyncStatus offline={double.offline} />);

    // gv-tester (F-061): the outbox summary loads async, so the retry
    // control first paints in its deliberately-disabled no-op state
    // (waiting === 0). Under the istanbul instrumentation the load settles
    // after the click and the spy never fires (0 calls, 2/2 coverage
    // runs). Wait until the control is ENABLED — re-queried inside the
    // wait so a replaced node cannot go stale — before clicking. This
    // waits for the seam contract (something waiting → enabled), never a
    // timing value; the same load-wait pattern as the failed-marker
    // finder above (F-039 rider).
    await waitFor(() => {
      const button = screen.getByTestId("sync-retry") as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    }, { timeout: SETTLED_TIMEOUT_MS });
    const retry = screen.getByTestId("sync-retry") as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(double.flush).toHaveBeenCalledWith({ force: true });
  });

  it("retry stays a no-op while nothing is waiting: disabled, never called", async () => {
    const double = offlineDouble(true);
    render(<SyncStatus offline={double.offline} />);

    const retry = await screen.findByTestId("sync-retry");
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(retry);
    expect(double.flush).not.toHaveBeenCalled();
  });
});

/** --- capture: offline submit confirms with the queued wording (F-036) --- */

describe("CaptureScreen offline submit (F-036)", () => {
  it("offline submit shows the queued wording and the waiting count", async () => {
    const double = offlineDouble(false);
    const tasks = mockTasks(okResult());
    // The real stub seam applies the capture locally AND queues it durably
    // (F-033); the mock mirrors that so the confirmation's waiting count is
    // computed the way it will be in the field.
    tasks.createTask = vi.fn(async () => {
      await seedCapture(double, "capture-test-1");
      return okResult();
    });

    await fillAndSubmit(tasks, double.offline);

    const syncLine = screen.getByTestId("capture-confirmation-sync");
    expect(syncLine.textContent).toContain(OFFLINE_QUEUED_NOTICE);
    // The just-enqueued capture is the one waiting record.
    expect(syncLine.textContent).toContain("1 task waiting to sync");
    // The confirmation stays the role="status" persistence evidence (F-011).
    expect(screen.getByTestId("capture-confirmation").getAttribute("role")).toBe(
      "status",
    );
  });

  it("online submit shows no queued wording (nothing queued offline)", async () => {
    const double = offlineDouble(true);
    const tasks = mockTasks(okResult());

    await fillAndSubmit(tasks, double.offline);

    expect(screen.queryByTestId("capture-confirmation-sync")).toBeNull();
  });
});

/** --- recent list: not-yet-synced rows are marked (F-036) --- */

describe("RecentTasks sync markers (F-036)", () => {
  it("rows with an unresolved outbox record get the Waiting to sync marker", async () => {
    const double = offlineDouble(true);
    await act(() => seedCapture(double, "task-0001"));
    const tasks = mockTasks(okResult());
    tasks.listRecentTasks = vi.fn<GroundworkTasks["listRecentTasks"]>(
      async () => ({
        ok: true,
        tasks: [task({ id: "task-0001" }), task({ id: "task-0002" })],
      }),
    );

    render(<RecentTasks tasks={tasks} offline={double.offline} />);

    const rows = await screen.findAllByTestId("recent-task");
    expect(rows).toHaveLength(2);
    expect(
      rows[0]?.querySelector('[data-testid="recent-task-unsynced"]')
        ?.textContent,
    ).toContain("Waiting to sync");
    // The second task has no unresolved record — no marker on its row.
    expect(
      rows[1]?.querySelector('[data-testid="recent-task-unsynced"]'),
    ).toBeNull();
  });
});
