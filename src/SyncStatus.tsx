import { useCallback, useEffect, useRef, useState } from "react";
import { data } from "./data";
import {
  formatWaitingToSync,
  sameSnapshot,
  summarizeOutbox,
  SYNC_POLL_MS,
} from "./sync-status";
import type { SyncStatusSnapshot } from "./sync-status";
import type { GroundworkOffline } from "./data/types";

interface SyncStatusProps {
  /** Injectable for tests; defaults to the app's data layer. */
  offline?: GroundworkOffline;
}

/**
 * The pending-sync read (F-036): one snapshot of connectivity plus the
 * unresolved outbox counts. Refreshes on mount, on connectivity changes and
 * window focus (the sync engine's auto-flush triggers, F-035), after each
 * manual flush, and on a 1s poll so an auto-flush's completion (and any
 * other outbox change) shows up without a navigation.
 */
export function useSyncStatus(
  offline: GroundworkOffline,
): { status: SyncStatusSnapshot; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<SyncStatusSnapshot>(() =>
    summarizeOutbox(offline.connectivity.online, []),
  );
  const activeRef = useRef(true);
  const inFlightRef = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const online = offline.connectivity.online;
      const records = await offline.listRecords();
      if (activeRef.current) {
        const next = summarizeOutbox(online, records);
        // Bail out when nothing changed (sameSnapshot): identical reference,
        // no re-render — the 1s poll on an unchanged outbox stays silent.
        setStatus((prev) => (sameSnapshot(prev, next) ? prev : next));
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [offline]);

  useEffect(() => {
    activeRef.current = true;
    void refresh();
    const unsubscribe = offline.connectivity.onChange(() => void refresh());
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => void refresh(), SYNC_POLL_MS);
    return () => {
      activeRef.current = false;
      unsubscribe();
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [refresh]);

  return { status, refresh };
}

/**
 * Pending-sync surface (F-036): a role="status" live readout (the F-017
 * geo-readout precedent) of online/offline and, while the outbox holds
 * unresolved records, the waiting count — plus, when records are parked as
 * failed, a visible marker and the affected tasks (plain DOM list), and the
 * manual "Retry sync" control wired to F-035's flush hook with force (the
 * stuck-sync nudge: one explicit pass overriding backoff and poison
 * parking). Disabled — a deliberate no-op — when nothing is waiting.
 */
export default function SyncStatus({ offline = data.offline }: SyncStatusProps) {
  const { status, refresh } = useSyncStatus(offline);
  const [retrying, setRetrying] = useState(false);

  async function handleRetry() {
    if (retrying || status.waiting === 0) return;
    setRetrying(true);
    try {
      await offline.flush({ force: true });
      await refresh();
    } finally {
      setRetrying(false);
    }
  }

  const nothingWaiting = status.waiting === 0;

  return (
    <div role="status" data-testid="sync-status">
      <p data-testid="sync-status-text">
        {status.online ? "Online" : "Offline"} —{" "}
        {nothingWaiting
          ? "all changes synced."
          : `${formatWaitingToSync(status.waiting)}.`}
      </p>
      {status.failed === 0 ? null : (
        <div data-testid="sync-failed">
          <p data-testid="sync-failed-marker">
            {status.failed}{" "}
            {status.failed === 1 ? "change" : "changes"} failed to sync:
          </p>
          <ul data-testid="sync-failed-list">
            {status.failedTasks.map((task) => (
              <li key={task.id} data-testid="sync-failed-task">
                {task.label}
              </li>
            ))}
          </ul>
        </div>
      )}
      <button
        type="button"
        onClick={() => void handleRetry()}
        disabled={nothingWaiting || retrying}
        data-testid="sync-retry"
      >
        {retrying ? "Syncing…" : "Retry sync"}
      </button>
    </div>
  );
}
