import { useEffect, useState } from "react";
import { data } from "./data";
import { unresolvedTaskIds } from "./sync-status";
import { formatLocationSummary, formatTaskDate } from "./task-summary";
import type {
  GroundworkOffline,
  GroundworkTask,
  GroundworkTasks,
} from "./data/types";

interface RecentTasksProps {
  /** Injectable for tests; defaults to the app's data layer. */
  tasks?: GroundworkTasks;
  /** How many tasks to request (F-011: the last 10). */
  limit?: number;
  /** Injectable for tests; defaults to the app's data layer. */
  offline?: GroundworkOffline;
}

/**
 * Recent-captures list (F-011): the last `limit` tasks from the seam, newest
 * first, on the signed-in home. Deliberately minimal — this is NOT the M3
 * board (no queues, claim, assign, filters, or status changes); it exists so
 * a capture is visibly persisted before the board exists. Any signed-in
 * staff member sees it. Ordering belongs to the seam (listRecentTasks is
 * newest-first); the list renders that order as-is. While the seam has not
 * answered, or when it refuses, the screen says so instead of showing
 * nothing (F-004 honesty: no fake content).
 */
export default function RecentTasks({
  tasks = data.tasks,
  limit = 10,
  offline = data.offline,
}: RecentTasksProps) {
  const [recent, setRecent] = useState<GroundworkTask[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // F-036: tasks with an unresolved outbox record (pending/failed) get a
  // visible "Waiting to sync" marker on their row.
  const [unsynced, setUnsynced] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let active = true;
    void Promise.all([
      tasks.listRecentTasks(limit),
      offline.listRecords(),
    ]).then(([result, records]) => {
      if (!active) return;
      if (result.ok) {
        setRecent(result.tasks);
        setUnsynced(unresolvedTaskIds(records));
        setLoadError(null);
      } else {
        setRecent(null);
        setUnsynced(new Set());
        setLoadError(result.message);
      }
    });
    return () => {
      active = false;
    };
  }, [tasks, limit, offline]);

  if (loadError !== null) {
    return (
      <p role="alert" data-testid="recent-tasks-error">
        {loadError}
      </p>
    );
  }
  if (recent === null) {
    return <p data-testid="recent-loading">Loading recent tasks…</p>;
  }
  if (recent.length === 0) {
    return (
      <p data-testid="home-empty-state">
        No tasks captured yet. Use the Capture tab to add the first one.
      </p>
    );
  }
  return (
    <ul data-testid="recent-tasks">
      {recent.map((task) => (
        <li key={task.id} data-testid="recent-task">
          <p data-testid="recent-task-description">{task.description}</p>
          <p>
            <span data-testid="recent-task-date">
              {formatTaskDate(task.createdAt)}
            </span>
            {" — "}
            <span data-testid="recent-task-photos">
              {task.photoRefs.length}{" "}
              {task.photoRefs.length === 1 ? "photo" : "photos"}
            </span>
            {" — "}
            <span data-testid="recent-task-location">
              {formatLocationSummary(task.location)}
            </span>
            {" — "}
            <span data-testid="recent-task-status">{task.status}</span>
            {unsynced.has(task.id) ? (
              <>
                {" — "}
                <span data-testid="recent-task-unsynced">
                  Waiting to sync
                </span>
              </>
            ) : null}
          </p>
        </li>
      ))}
    </ul>
  );
}
