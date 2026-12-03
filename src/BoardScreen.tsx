import { useCallback, useEffect, useMemo, useState } from "react";
import { data } from "./data";
import { formatTaskShortDate } from "./task-summary";
import { taskDetailHash } from "./routes";
import type {
  GroundworkAccounts,
  GroundworkSession,
  GroundworkTask,
  GroundworkTaskQueueFilter,
  GroundworkTaskTransitionResult,
  GroundworkTasks,
  GroundworkUser,
  GroundworkZones,
} from "./data/types";

interface BoardScreenProps {
  session: GroundworkSession;
  /** Injectable for tests; defaults to the app's data layer. */
  tasks?: GroundworkTasks;
  accounts?: GroundworkAccounts;
  /** Injectable for tests; defaults to the app's data layer (F-048). */
  zones?: GroundworkZones;
}

/**
 * The three board queues (F-022, §7.3 + F-021 D4): the two team tags plus the
 * untagged queue, in that order. Stacked sections — not tabs — so every queue
 * stays visible on one phone screen (§7.10(a) check-in surface) and one
 * team's work never hides behind another's; no tab state to manage with
 * gloves on. The seam orders each queue oldest-unfinished-first; rows render
 * that order as-is (the F-011 rule).
 */
const BOARD_QUEUES: ReadonlyArray<{
  key: "gardening" | "lawn" | "untagged";
  heading: string;
  filter: Pick<GroundworkTaskQueueFilter, "team">;
}> = [
  { key: "gardening", heading: "Gardening", filter: { team: "gardening" } },
  { key: "lawn", heading: "Lawn", filter: { team: "lawn" } },
  { key: "untagged", heading: "Untagged", filter: { team: "untagged" } },
];

type QueueKey = (typeof BOARD_QUEUES)[number]["key"];

type QueueMap = Record<QueueKey, GroundworkTask[] | null>;

/**
 * Task board (F-022, §7.3/§7.10(a)): team/untagged queues with the M3
 * lifecycle actions — Claim (any signed-in staff, new tasks), Complete
 * (owner or PM, assigned tasks), Assign (PM only), Release (owner or PM) —
 * plus the my-tasks check-in filter, a specialty filter, and the include-done
 * toggle (D4: completed work stays reachable through the seam's filter).
 *
 * Convention: controls render only where the signed-in role may use them
 * (the F-003 nav-gating precedent) — a row never shows a dead button. After
 * every action the queues refetch through the seam, so the board shows the
 * seam's truth rather than optimistic guesses (F-004 honesty).
 */
export default function BoardScreen({
  session,
  tasks = data.tasks,
  accounts = data.accounts,
  zones = data.zones,
}: BoardScreenProps) {
  const [queues, setQueues] = useState<QueueMap | null>(null);
  // F-048: zone names for the rows' zone line (name-or-hide — a board row
  // with an unresolved id stays clean rather than showing a bare uuid).
  const [zoneNames, setZoneNames] = useState<Map<string, string>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [myTasksOnly, setMyTasksOnly] = useState(false);
  const [includeDone, setIncludeDone] = useState(false);
  const [specialtyTag, setSpecialtyTag] = useState("");
  const [staff, setStaff] = useState<GroundworkUser[] | null>(null);
  const [staffError, setStaffError] = useState<string | null>(null);

  // F-048: one active-zones read per mount — the board shows each task's
  // zone by name (deliverable 6); a refused/unavailable read leaves rows
  // zone-line-less (name-or-hide) rather than showing raw ids.
  useEffect(() => {
    let active = true;
    void zones.listActiveZones().then((result) => {
      if (!active || !result.ok) return;
      setZoneNames(new Map(result.zones.map((zone) => [zone.id, zone.name])));
    });
    return () => {
      active = false;
    };
  }, [zones]);

  const isPM = session.user.role === "property-manager";
  const myEmail = session.user.email;

  /** One load = one listQueues call per queue, all through the seam. */
  const fetchQueues = useCallback(async (): Promise<QueueMap | string> => {
    const results = await Promise.all(
      BOARD_QUEUES.map((queue) =>
        tasks.listQueues({
          ...queue.filter,
          specialtyTag: specialtyTag === "" ? undefined : specialtyTag,
          includeDone,
        }),
      ),
    );
    const failed = results.find((result) => !result.ok);
    if (failed !== undefined && !failed.ok) {
      return failed.message;
    }
    return {
      gardening: results[0].ok ? results[0].tasks : [],
      lawn: results[1].ok ? results[1].tasks : [],
      untagged: results[2].ok ? results[2].tasks : [],
    };
  }, [tasks, specialtyTag, includeDone]);

  const applyQueues = useCallback((outcome: QueueMap | string) => {
    if (typeof outcome === "string") {
      setQueues(null);
      setLoadError(outcome);
      return;
    }
    setLoadError(null);
    setQueues(outcome);
  }, []);

  const loadQueues = useCallback(async () => {
    applyQueues(await fetchQueues());
  }, [fetchQueues, applyQueues]);

  useEffect(() => {
    let active = true;
    void fetchQueues().then((outcome) => {
      if (active) applyQueues(outcome);
    });
    return () => {
      active = false;
    };
  }, [fetchQueues, applyQueues]);

  // The assign picker draws from the accounts seam (PM-only per F-003) —
  // loaded only for the PM, and only enabled accounts are assignable.
  useEffect(() => {
    if (!isPM) return;
    let active = true;
    void accounts.listAccounts().then((result) => {
      if (!active) return;
      if (result.ok) {
        setStaff(result.accounts.filter((account) => account.enabled));
        setStaffError(null);
      } else {
        setStaff(null);
        setStaffError(result.message);
      }
    });
    return () => {
      active = false;
    };
  }, [accounts, isPM]);

  /** Runs one lifecycle action, then refetches so the board stays truthful. */
  async function runAction(
    taskId: string,
    action: (id: string) => Promise<GroundworkTaskTransitionResult>,
  ) {
    if (busyTaskId !== null) return;
    setBusyTaskId(taskId);
    setActionError(null);
    try {
      const result = await action(taskId);
      if (!result.ok) setActionError(result.message);
    } finally {
      setBusyTaskId(null);
    }
    await loadQueues();
  }

  // Distinct specialty tags observed across the loaded queues feed the
  // filter select; the filter itself still runs at the seam (fetchQueues).
  const specialtyOptions = useMemo(() => {
    const tags = new Set<string>();
    if (queues !== null) {
      for (const list of Object.values(queues)) {
        for (const task of list ?? []) {
          for (const tag of task.specialtyTags ?? []) tags.add(tag);
        }
      }
    }
    return [...tags].sort((a, b) => a.localeCompare(b));
  }, [queues]);

  const visibleQueues: QueueMap | null = useMemo(() => {
    if (queues === null) return null;
    if (!myTasksOnly) return queues;
    const pick = (list: GroundworkTask[] | null) =>
      (list ?? []).filter((task) => task.ownerId === myEmail);
    return {
      gardening: pick(queues.gardening),
      lawn: pick(queues.lawn),
      untagged: pick(queues.untagged),
    };
  }, [queues, myTasksOnly, myEmail]);

  return (
    <section data-testid="board-screen" aria-labelledby="board-heading">
      <h1 id="board-heading">Task board</h1>
      {loadError !== null ? (
        <p role="alert" data-testid="board-error">
          {loadError}
        </p>
      ) : null}
      {actionError !== null ? (
        <p role="alert" data-testid="board-action-error">
          {actionError}
        </p>
      ) : null}
      {isPM && staffError !== null ? (
        <p role="alert" data-testid="board-staff-error">
          {staffError}
        </p>
      ) : null}

      <fieldset data-testid="board-filters">
        <legend>Filters</legend>
        <input
          type="checkbox"
          id="board-my-tasks-toggle"
          data-testid="board-my-tasks-toggle"
          checked={myTasksOnly}
          onChange={(event) => setMyTasksOnly(event.target.checked)}
        />
        <label htmlFor="board-my-tasks-toggle">My tasks</label>
        <input
          type="checkbox"
          id="board-include-done-toggle"
          data-testid="board-include-done-toggle"
          checked={includeDone}
          onChange={(event) => setIncludeDone(event.target.checked)}
        />
        <label htmlFor="board-include-done-toggle">Include done</label>
        <label htmlFor="board-specialty-select">Specialty</label>
        <select
          id="board-specialty-select"
          data-testid="board-specialty-select"
          value={specialtyTag}
          onChange={(event) => setSpecialtyTag(event.target.value)}
          disabled={queues === null}
        >
          <option value="">All specialties</option>
          {specialtyOptions.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </fieldset>

      {visibleQueues === null && loadError === null ? (
        <p data-testid="board-loading">Loading board…</p>
      ) : null}
      {visibleQueues !== null
        ? BOARD_QUEUES.map((queue) => (
            <BoardQueueSection
              key={queue.key}
              heading={queue.heading}
              queueKey={queue.key}
              tasks={visibleQueues[queue.key]}
              includeDone={includeDone}
              session={session}
              isPM={isPM}
              staff={staff}
              zoneNames={zoneNames}
              busyTaskId={busyTaskId}
              onClaim={(id) => runAction(id, (taskId) => tasks.claimTask(taskId))}
              onComplete={(id) =>
                runAction(id, (taskId) => tasks.completeTask(taskId))
              }
              onRelease={(id) =>
                runAction(id, (taskId) => tasks.releaseTask(taskId))
              }
              onAssign={(id, userId) =>
                runAction(id, (taskId) => tasks.assignTask(taskId, userId))
              }
            />
          ))
        : null}
    </section>
  );
}

interface BoardQueueSectionProps {
  heading: string;
  queueKey: QueueKey;
  tasks: GroundworkTask[] | null;
  includeDone: boolean;
  session: GroundworkSession;
  isPM: boolean;
  staff: GroundworkUser[] | null;
  zoneNames: Map<string, string>;
  busyTaskId: string | null;
  onClaim(id: string): Promise<void>;
  onComplete(id: string): Promise<void>;
  onRelease(id: string): Promise<void>;
  onAssign(id: string, userId: string): Promise<void>;
}

/** One stacked queue section with its plain-text empty state. */
function BoardQueueSection({
  heading,
  queueKey,
  tasks,
  includeDone,
  session,
  isPM,
  staff,
  zoneNames,
  busyTaskId,
  onClaim,
  onComplete,
  onRelease,
  onAssign,
}: BoardQueueSectionProps) {
  return (
    <section
      data-testid={`board-queue-${queueKey}`}
      aria-labelledby={`board-queue-${queueKey}-heading`}
    >
      <h2 id={`board-queue-${queueKey}-heading`}>{heading}</h2>
      {tasks !== null && tasks.length === 0 ? (
        <p data-testid={`board-queue-${queueKey}-empty`}>
          {includeDone ? "No tasks" : "No open tasks"}
        </p>
      ) : null}
      {tasks !== null && tasks.length > 0 ? (
        <ul data-testid={`board-queue-${queueKey}-list`}>
          {tasks.map((task) => (
            <BoardTaskRow
              key={task.id}
              task={task}
              session={session}
              isPM={isPM}
              staff={staff}
              zoneNames={zoneNames}
              busy={busyTaskId === task.id}
              anyBusy={busyTaskId !== null}
              onClaim={onClaim}
              onComplete={onComplete}
              onRelease={onRelease}
              onAssign={onAssign}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

interface BoardTaskRowProps {
  task: GroundworkTask;
  session: GroundworkSession;
  isPM: boolean;
  staff: GroundworkUser[] | null;
  zoneNames: Map<string, string>;
  busy: boolean;
  anyBusy: boolean;
  onClaim(id: string): Promise<void>;
  onComplete(id: string): Promise<void>;
  onRelease(id: string): Promise<void>;
  onAssign(id: string, userId: string): Promise<void>;
}

/**
 * One board row: description, status, short created date, owner when
 * claimed/assigned (§7.3 — the owner is shown as their email, the seam's
 * identity key), specialty tags, and only the action controls this viewer
 * may use. Complete completes plainly (note/photos are optional at the seam;
 * the F-023 detail view is where a dressed completion belongs).
 */
function BoardTaskRow({
  task,
  session,
  isPM,
  staff,
  zoneNames,
  busy,
  anyBusy,
  onClaim,
  onComplete,
  onRelease,
  onAssign,
}: BoardTaskRowProps) {
  const [assignee, setAssignee] = useState("");
  const isOwner = task.ownerId === session.user.email;
  const ownerOrPM = isOwner || isPM;
  const assignable = task.status === "new" || task.status === "assigned";

  return (
    <li data-testid="board-task">
      <p data-testid="board-task-description">
        {/* F-023: every board row deep-links into the task's detail view
            (#/task/:id), where the full record and history live. */}
        <a
          href={taskDetailHash(task.id)}
          data-testid="board-task-link"
        >
          {task.description}
        </a>
      </p>
      <p>
        <span data-testid="board-task-status">{task.status}</span>
        {" — "}
        <span data-testid="board-task-date">
          {formatTaskShortDate(task.createdAt)}
        </span>
        {task.ownerId !== undefined ? (
          <>
            {" — "}
            <span data-testid="board-task-owner">
              Owner: {task.ownerId}
              {isOwner ? " (you)" : ""}
            </span>
          </>
        ) : null}
      </p>
      {task.specialtyTags !== undefined && task.specialtyTags.length > 0 ? (
        <p data-testid="board-task-tags">
          Specialty: {task.specialtyTags.join(", ")}
        </p>
      ) : null}
      {/* F-048 (deliverable 6): the row's zone, name-resolved; hidden when
          the name is unresolved (offline reads refuse zones, F-045) rather
          than showing a bare uuid. */}
      {task.zoneId !== undefined && zoneNames.has(task.zoneId) ? (
        <p data-testid="board-task-zone">Zone: {zoneNames.get(task.zoneId)}</p>
      ) : null}
      {task.status === "new" || task.status === "assigned" ? (
        <p data-testid="board-task-actions">
          {task.status === "new" ? (
            <button
              type="button"
              data-testid="board-claim"
              disabled={anyBusy}
              onClick={() => void onClaim(task.id)}
            >
              Claim
            </button>
          ) : null}
          {task.status === "assigned" && ownerOrPM ? (
            <>
              <button
                type="button"
                data-testid="board-complete"
                disabled={busy}
                onClick={() => void onComplete(task.id)}
              >
                Complete
              </button>
              <button
                type="button"
                data-testid="board-release"
                disabled={busy}
                onClick={() => void onRelease(task.id)}
              >
                Release
              </button>
            </>
          ) : null}
          {isPM && assignable ? (
            <>
              <label htmlFor={`board-assign-select-${task.id}`}>
                Assign to
              </label>
              <select
                id={`board-assign-select-${task.id}`}
                data-testid="board-assign-select"
                value={assignee}
                onChange={(event) => setAssignee(event.target.value)}
              >
                <option value="">Choose staff…</option>
                {(staff ?? []).map((account) => (
                  <option key={account.email} value={account.email}>
                    {account.displayName} ({account.email})
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="board-assign-button"
                disabled={busy || assignee === ""}
                onClick={() => void onAssign(task.id, assignee)}
              >
                Assign
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}
