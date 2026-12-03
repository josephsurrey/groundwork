// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import RecentTasks from "./RecentTasks";
import type {
  GroundworkListRecentTasksResult,
  GroundworkTask,
  GroundworkTasks,
} from "./data/types";

afterEach(cleanup);

/** A persisted task with F-011's displayed fields, overridable per test. */
function task(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-0001",
    villageKey: "default",
    description: "Clear fallen leaves from the walkway",
    photoRefs: ["data:image/jpeg;base64,AAA"],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: "2026-11-30T09:05:00.000Z",
    ...overrides,
  };
}

function okResult(tasks: GroundworkTask[]): GroundworkListRecentTasksResult {
  return { ok: true, tasks };
}

function mockTasks(
  result: GroundworkListRecentTasksResult,
): GroundworkTasks {
  return {
    createTask: vi.fn(),
    listRecentTasks: vi.fn<GroundworkTasks["listRecentTasks"]>(
      async () => result,
    ),
    // M3 lifecycle methods (F-021): unused by the list under test.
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

describe("RecentTasks (F-011)", () => {
  it("renders the seam's tasks newest-first with their fields", async () => {
    // The seam is newest-first (types.ts); the list renders that order as-is.
    const tasks = mockTasks(
      okResult([
        task({
          id: "task-0002",
          description: "Sweep the gravel path by the sunroom",
          location: { source: "manual", note: "By the sunroom gate" },
        }),
        task({
          id: "task-0001",
          description: "Clear fallen leaves from the walkway",
        }),
      ]),
    );
    render(<RecentTasks tasks={tasks} />);

    const rows = await screen.findAllByTestId("recent-task");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain(
      "Sweep the gravel path by the sunroom",
    );
    expect(rows[1]?.textContent).toContain("Clear fallen leaves");
    // Field summary: date, photo count, location, status ("new").
    expect(rows[0]?.textContent).toContain("1 photo");
    expect(rows[0]?.textContent).toContain("By the sunroom gate");
    expect(rows[0]?.textContent).toContain("new");
    expect(
      rows[0]?.querySelector('[data-testid="recent-task-date"]')?.textContent,
    ).toMatch(
      /^\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}, \d{2}:\d{2}$/,
    );
    // The seam was asked for the last 10.
    expect(tasks.listRecentTasks).toHaveBeenCalledWith(10);
  });

  it("shows the note for a GPS fix that carries one, and 'GPS' for a bare fix", async () => {
    const tasks = mockTasks(
      okResult([
        task({
          id: "task-0002",
          location: {
            source: "gps",
            lat: 51.5,
            lon: -0.1,
            accuracyM: 12,
          },
        }),
        task({
          id: "task-0001",
          location: {
            source: "gps",
            lat: 51.5,
            lon: -0.1,
            accuracyM: 12,
            note: "Villa 12 back gate",
          },
        }),
      ]),
    );
    render(<RecentTasks tasks={tasks} />);

    const rows = await screen.findAllByTestId("recent-task");
    expect(
      rows[0]?.querySelector('[data-testid="recent-task-location"]')
        ?.textContent,
    ).toBe("GPS");
    expect(
      rows[1]?.querySelector('[data-testid="recent-task-location"]')
        ?.textContent,
    ).toBe("Villa 12 back gate");
  });

  it("shows a loading line until the seam answers, then the list", async () => {
    const pending: {
      resolve?: (result: GroundworkListRecentTasksResult) => void;
    } = {};
    const tasks: GroundworkTasks = {
      createTask: vi.fn(),
      listRecentTasks: vi.fn<GroundworkTasks["listRecentTasks"]>(
        () =>
          new Promise<GroundworkListRecentTasksResult>((resolve) => {
            pending.resolve = resolve;
          }),
      ),
      listQueues: vi.fn(),
      claimTask: vi.fn(),
      assignTask: vi.fn(),
      releaseTask: vi.fn(),
      completeTask: vi.fn(),
      updateTaskTags: vi.fn(),
    updateTaskZone: vi.fn(),
      listTaskEvents: vi.fn(),
    };
    render(<RecentTasks tasks={tasks} />);

    expect(screen.getByTestId("recent-loading").textContent).toContain(
      "Loading recent tasks",
    );
    pending.resolve?.(okResult([task()]));
    await screen.findByTestId("recent-tasks");
    expect(screen.queryByTestId("recent-loading")).toBeNull();
  });

  it("shows the visible empty state when the seam has no tasks", async () => {
    render(<RecentTasks tasks={mockTasks(okResult([]))} />);

    const empty = await screen.findByTestId("home-empty-state");
    expect(empty.textContent).toContain("No tasks captured yet");
    // And no list is rendered at all — nothing fake, nothing stale.
    expect(screen.queryByTestId("recent-tasks")).toBeNull();
  });

  it("shows the seam's refusal as a visible alert", async () => {
    const tasks = mockTasks({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see recent tasks",
    });
    render(<RecentTasks tasks={tasks} />);

    await screen.findByTestId("recent-tasks-error");
    expect(screen.getByRole("alert").textContent).toBe(
      "Sign in to see recent tasks",
    );
    expect(screen.queryByTestId("recent-tasks")).toBeNull();
  });

  it("passes a custom limit through to the seam", async () => {
    const tasks = mockTasks(okResult([]));
    render(<RecentTasks tasks={tasks} limit={3} />);
    await screen.findByTestId("home-empty-state");
    expect(tasks.listRecentTasks).toHaveBeenCalledWith(3);
  });

  it("ignores a stale response that lands after the tasks seam changes", async () => {
    // gv-tester (F-011) lifecycle regression: Home → Capture → Home quickly
    // means a previous effect's slow promise can land after the fresh one.
    // The active-guard must drop it — a stale list must never overwrite the
    // fresh one (nothing-gets-lost corollary: the list shows what IS stored).
    const pending: {
      resolve?: (result: GroundworkListRecentTasksResult) => void;
    } = {};
    const stale: GroundworkTasks = {
      createTask: vi.fn(),
      listRecentTasks: vi.fn<GroundworkTasks["listRecentTasks"]>(
        () =>
          new Promise<GroundworkListRecentTasksResult>((resolve) => {
            pending.resolve = resolve;
          }),
      ),
      listQueues: vi.fn(),
      claimTask: vi.fn(),
      assignTask: vi.fn(),
      releaseTask: vi.fn(),
      completeTask: vi.fn(),
      updateTaskTags: vi.fn(),
    updateTaskZone: vi.fn(),
      listTaskEvents: vi.fn(),
    };
    const fresh = mockTasks(
      okResult([task({ id: "task-0002", description: "Fresh task" })]),
    );
    const { rerender } = render(<RecentTasks tasks={stale} />);
    rerender(<RecentTasks tasks={fresh} />);
    await screen.findByTestId("recent-tasks");
    expect(screen.getByTestId("recent-tasks").textContent).toContain(
      "Fresh task",
    );
    // The stale mount's promise lands late; act flushes its then-callback.
    await act(async () => {
      pending.resolve?.(
        okResult([task({ id: "task-0001", description: "Stale task" })]),
      );
    });
    const listText = screen.getByTestId("recent-tasks").textContent;
    expect(listText).toContain("Fresh task");
    expect(listText).not.toContain("Stale task");
  });
});
