import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { data } from "./data";
import { TASK_PHOTO_MAX_COUNT } from "./data/task-validation";
import type {
  GroundworkAccounts,
  GroundworkCompleteTaskInput,
  GroundworkSession,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskTeam,
  GroundworkTaskTransitionResult,
  GroundworkTasks,
  GroundworkUser,
  GroundworkZone,
  GroundworkZones,
} from "./data/types";
import { browserCodec, compressPhoto } from "./photo";
import type { PhotoCodec, PhotoSize } from "./photo";
import {
  formatCoordinates,
  formatLocationSummary,
  formatTaskDate,
  taskEventSummaries,
} from "./task-summary";

interface TaskDetailScreenProps {
  session: GroundworkSession;
  /** The task id parsed from the #/task/:id hash (App). */
  taskId: string;
  /** Injectable for tests; defaults to the app's data layer. */
  tasks?: GroundworkTasks;
  accounts?: GroundworkAccounts;
  /** Injectable for tests; defaults to the app's data layer. */
  zones?: GroundworkZones;
  /** Injectable for tests; defaults to the real browser canvas codec. */
  photoCodec?: PhotoCodec;
}

/** One attached completion photo after compression (the F-009 shape). */
interface AttachedPhoto {
  photo: { bytes: Uint8Array; filename: string; mime: string };
  size: PhotoSize;
}

/**
 * Task detail (F-023, §8 M3 "history/evidence record"): the full record for
 * one task at #/task/:id — description, photo refs with alt text, location as
 * text (note + coordinates, the F-010 readout pattern), resident-request
 * fields when present (unit, Lumin reference; the requester's name only when
 * set — minimal-PII default, §7.7/§10.1), status, owner, and created-by/at —
 * plus the append-only history list: every listTaskEvents event with type,
 * actor (resolved through the accounts seam where the viewer may; otherwise
 * the identity id), timestamp, and a payload summary (§7.4). Correct-forward
 * (§7.17): prior history stays visible and there is deliberately NO deletion
 * affordance here.
 *
 * Detail actions gate exactly like the F-022 board: Complete (owner or PM,
 * from "assigned") with the F-009 capture pattern reused for the optional
 * completion photo plus an optional note (§7.5/D2 — a photo is encouraged,
 * never blocking; the actor record is mandatory and displayed); Assign (PM);
 * tag edit (PM-only, via updateTaskTags — F-021 D3); Release (owner or PM).
 * Controls render only where the signed-in role may use them (the F-003
 * nav-gating precedent); after every action the task and its history refetch
 * through the seam, so the record shows the seam's truth immediately (F-004
 * honesty) — the just-made transition appears in the history list at once.
 */
export default function TaskDetailScreen({
  session,
  taskId,
  tasks = data.tasks,
  accounts = data.accounts,
  zones = data.zones,
  photoCodec = browserCodec(),
}: TaskDetailScreenProps) {
  const [task, setTask] = useState<GroundworkTask | null>(null);
  const [events, setEvents] = useState<GroundworkTaskEvent[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [staff, setStaff] = useState<GroundworkUser[] | null>(null);
  const [busy, setBusy] = useState(false);
  // Completion form (F-009 pattern): note + optional photos, compressed at
  // file-select time so the seam only ever sees JPEG bytes.
  const [completeOpen, setCompleteOpen] = useState(false);
  const [completeNote, setCompleteNote] = useState("");
  const [completePhotos, setCompletePhotos] = useState<AttachedPhoto[]>([]);
  const [compressing, setCompressing] = useState(false);
  const [assignee, setAssignee] = useState("");
  const [tagTeam, setTagTeam] = useState<"untagged" | GroundworkTaskTeam>(
    "untagged",
  );
  const [tagSpecialty, setTagSpecialty] = useState("");
  // F-048: zone names (id → name); activeZones feeds the correction select.
  const [zoneNames, setZoneNames] = useState<Map<string, string>>(new Map());
  const [activeZones, setActiveZones] = useState<GroundworkZone[]>([]);
  const [zoneChoice, setZoneChoice] = useState("");

  const isPM = session.user.role === "property-manager";
  const myEmail = session.user.email;
  const isOwner = task?.ownerId === myEmail;
  const ownerOrPM = isOwner || isPM;

  /**
   * One load = two seam calls: the task record and its append-only history.
   * The seam has no single-task getter, so the record comes from
   * listQueues({ includeDone: true }) — D4's flag makes done tasks reachable
   * through the seam, and this is the detail's read path for exactly that.
   */
  const fetchDetail = useCallback(async () => {
    const [queueResult, eventResult] = await Promise.all([
      tasks.listQueues({ includeDone: true }),
      tasks.listTaskEvents(taskId),
    ]);
    if (!eventResult.ok) {
      setTask(null);
      setEvents(null);
      if (eventResult.reason === "not-found") {
        setNotFound(true);
      } else {
        setLoadError(eventResult.message);
      }
      return;
    }
    if (!queueResult.ok) {
      setLoadError(queueResult.message);
      return;
    }
    const found =
      queueResult.tasks.find((candidate) => candidate.id === taskId) ?? null;
    if (found === null) {
      setTask(null);
      setEvents(null);
      setNotFound(true);
      return;
    }
    setNotFound(false);
    setLoadError(null);
    setTask(found);
    setEvents(eventResult.events);
  }, [tasks, taskId]);

  useEffect(() => {
    void fetchDetail();
  }, [fetchDetail]);

  // The assign picker draws from the accounts seam (PM-only per F-003), like
  // the board's; enabled accounts only.
  useEffect(() => {
    if (!isPM) return;
    let active = true;
    void accounts.listAccounts().then((result) => {
      if (!active) return;
      setStaff(result.ok ? result.accounts.filter((a) => a.enabled) : null);
    });
    return () => {
      active = false;
    };
  }, [accounts, isPM]);

  /**
   * Actor/owner display names (deliverable 2/3): the viewer's own name comes
   * from the session, everyone else's from the accounts seam — which is
   * PM-only (F-003), so a non-PM viewer falls back to the identity id (the
   * spec's fallback) rather than showing nothing.
   */
  const resolveName = useCallback(
    (id: string): string => {
      if (id === myEmail) return session.user.displayName;
      const match = (staff ?? []).find((account) => account.email === id);
      return match !== undefined ? match.displayName : id;
    },
    [myEmail, session, staff],
  );

  // Tag form starts from the task's current tags on every refetch.
  useEffect(() => {
    if (task !== null) {
      setTagTeam(task.team ?? "untagged");
      setTagSpecialty((task.specialtyTags ?? []).join(", "));
      // F-048: the zone-correction select starts from the current zone.
      setZoneChoice(task.zoneId ?? "");
    }
  }, [task]);

  // F-048: one active-zones read per mount (names + the correction
  // select's options; open to every signed-in role, F-045).
  useEffect(() => {
    let active = true;
    void zones.listActiveZones().then((result) => {
      if (!active || !result.ok) return;
      setActiveZones(result.zones);
      setZoneNames((current) => {
        const next = new Map(current);
        for (const zone of result.zones) next.set(zone.id, zone.name);
        return next;
      });
    });
    return () => {
      active = false;
    };
  }, [zones]);

  // F-048: zone ids referenced by task/history but missing from the active
  // list (a retired zone) resolve via getZone — retired rows stay readable.
  const unresolvedZoneIds = useMemo(() => {
    const ids = new Set<string>();
    if (task?.zoneId !== undefined) ids.add(task.zoneId);
    for (const event of events ?? []) {
      if (typeof event.payload.zoneId === "string" && event.payload.zoneId.length > 0) {
        ids.add(event.payload.zoneId);
      }
    }
    return [...ids].filter((id) => !zoneNames.has(id));
  }, [task, events, zoneNames]);

  useEffect(() => {
    if (unresolvedZoneIds.length === 0) return;
    let active = true;
    void Promise.all(
      unresolvedZoneIds.map(async (id) => ({ id, result: await zones.getZone(id) })),
    ).then((entries) => {
      if (!active) return;
      setZoneNames((current) => {
        const next = new Map(current);
        for (const { id, result } of entries) {
          if (result.ok) next.set(id, result.zone.name);
        }
        return next;
      });
    });
    return () => {
      active = false;
    };
  }, [unresolvedZoneIds, zones]);

  /** F-048: a zone id's display name (the id itself when unknown). */
  const resolveZoneName = useCallback(
    (zoneId: string): string => zoneNames.get(zoneId) ?? zoneId,
    [zoneNames],
  );

  // Payload summaries walk the events chronologically (tag/zone old → new);
  // they recompute when the history changes or a name resolution does.
  const summaries = useMemo(
    () =>
      events === null
        ? null
        : taskEventSummaries(events, resolveName, resolveZoneName),
    [events, resolveName, resolveZoneName],
  );

  async function handleZoneSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) return;
    await runTransition(() =>
      tasks.updateTaskZone(taskId, zoneChoice === "" ? null : zoneChoice),
    );
  }
  /** Runs one lifecycle action, then refetches so the history shows it now. */
  async function runTransition(
    action: () => Promise<GroundworkTaskTransitionResult>,
  ) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      await fetchDetail();
    } finally {
      setBusy(false);
    }
  }

  async function handleCompletePhotoChange(
    event: ChangeEvent<HTMLInputElement>,
  ) {
    const files = Array.from(event.target.files ?? []);
    // Clear the picker so re-selecting the same file fires a change again.
    event.target.value = "";
    setActionError(null);
    const slots = TASK_PHOTO_MAX_COUNT - completePhotos.length;
    if (files.length > slots) {
      setActionError(`Attach at most ${TASK_PHOTO_MAX_COUNT} photos`);
    }
    const accepted = files.slice(0, Math.max(0, slots));
    if (accepted.length === 0) return;
    setCompressing(true);
    try {
      for (const file of accepted) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const result = await compressPhoto(
          { bytes, filename: file.name, mime: file.type },
          photoCodec,
        );
        if (!result.ok) {
          setActionError(result.message);
          continue;
        }
        setCompletePhotos((current) => [
          ...current,
          { photo: result.photo, size: result.size },
        ]);
      }
    } finally {
      setCompressing(false);
    }
  }

  async function handleCompleteSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    if (busy || compressing) return;
    setBusy(true);
    setActionError(null);
    try {
      const input: GroundworkCompleteTaskInput = {};
      const note = completeNote.trim();
      if (note.length > 0) input.note = note;
      if (completePhotos.length > 0) {
        input.photos = completePhotos.map((entry) => entry.photo);
      }
      const result = await tasks.completeTask(taskId, input);
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setCompleteOpen(false);
      setCompleteNote("");
      setCompletePhotos([]);
      await fetchDetail();
    } finally {
      setBusy(false);
    }
  }

  async function handleAssign(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy || assignee === "") return;
    await runTransition(() => tasks.assignTask(taskId, assignee));
    setAssignee("");
  }

  async function handleTagsSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();
    if (busy) return;
    await runTransition(() =>
      tasks.updateTaskTags(taskId, {
        team: tagTeam === "untagged" ? null : tagTeam,
        specialtyTags: tagSpecialty
          .split(",")
          .map((tag) => tag.trim())
          .filter((tag) => tag.length > 0),
      }),
    );
  }

  const coordinates = task === null ? null : formatCoordinates(task.location);

  const showComplete =
    task !== null && task.status === "assigned" && ownerOrPM;
  const showAssign =
    task !== null &&
    isPM &&
    (task.status === "new" || task.status === "assigned");

  return (
    <section
      data-testid="task-detail-screen"
      aria-labelledby="task-detail-heading"
    >
      <h1 id="task-detail-heading">Task detail</h1>
      {loadError !== null ? (
        <p role="alert" data-testid="task-detail-error">
          {loadError}
        </p>
      ) : null}
      {notFound ? (
        <p data-testid="task-detail-not-found">
          No task found for this id
        </p>
      ) : null}
      {task === null && !notFound && loadError === null ? (
        <p data-testid="task-detail-loading">Loading task…</p>
      ) : null}
      {task !== null ? (
        <>
          <p data-testid="task-detail-description">{task.description}</p>
          <p>
            <span data-testid="task-detail-status">{task.status}</span>
            {task.ownerId !== undefined ? (
              <>
                {" — "}
                <span data-testid="task-detail-owner">
                  Owner: {resolveName(task.ownerId)}
                  {isOwner ? " (you)" : ""}
                </span>
              </>
            ) : null}
          </p>
          <p data-testid="task-detail-created">
            Captured by {resolveName(task.createdBy)} on{" "}
            {formatTaskDate(task.createdAt)}
          </p>
          <p data-testid="task-detail-location">
            Location: {formatLocationSummary(task.location)}
            {coordinates !== null ? ` — ${coordinates}` : ""}
          </p>
          {/* F-048: the task's zone, name-resolved (raw id when unknown). */}
          {task.zoneId !== undefined ? (
            <p data-testid="task-detail-zone">Zone: {resolveZoneName(task.zoneId)}</p>
          ) : null}
          {task.resident !== undefined ? (
            <div data-testid="task-detail-resident">
              {task.resident.unit !== undefined ? (
                <p data-testid="task-detail-unit">
                  Unit {task.resident.unit}
                </p>
              ) : null}
              {task.resident.luminRef !== undefined ? (
                <p data-testid="task-detail-lumin-ref">
                  Lumin reference: {task.resident.luminRef}
                </p>
              ) : null}
              {/* §7.7: the requester's name renders only when set. */}
              {task.resident.requesterName !== undefined ? (
                <p data-testid="task-detail-requester">
                  Requested by {task.resident.requesterName}
                </p>
              ) : null}
            </div>
          ) : null}
          {task.specialtyTags !== undefined && task.specialtyTags.length > 0 ? (
            <p data-testid="task-detail-tags">
              Specialty: {task.specialtyTags.join(", ")}
            </p>
          ) : null}
          {task.photoRefs.length > 0 ? (
            <ul data-testid="task-detail-photos">
              {task.photoRefs.map((ref, index) => (
                <li key={index} data-testid="task-detail-photo-item">
                  <img
                    src={ref}
                    alt={`Photo ${index + 1} for this task`}
                    data-testid="task-detail-photo"
                  />
                </li>
              ))}
            </ul>
          ) : null}

          <h2 data-testid="task-detail-actions-heading">Actions</h2>
          {actionError !== null ? (
            <p role="alert" data-testid="task-detail-action-error">
              {actionError}
            </p>
          ) : null}
          {showComplete || showAssign || isPM ? (
            <div data-testid="task-detail-actions">
              {showComplete ? (
                <>
                  <button
                    type="button"
                    data-testid="task-detail-complete"
                    disabled={busy || compressing}
                    onClick={() => setCompleteOpen(true)}
                  >
                    Complete
                  </button>
                  <button
                    type="button"
                    data-testid="task-detail-release"
                    disabled={busy}
                    onClick={() =>
                      void runTransition(() => tasks.releaseTask(taskId))
                    }
                  >
                    Release
                  </button>
                </>
              ) : null}
              {showAssign ? (
                <form onSubmit={handleAssign} data-testid="task-detail-assign">
                  <label htmlFor="task-detail-assign-select">Assign to</label>
                  <select
                    id="task-detail-assign-select"
                    data-testid="task-detail-assign-select"
                    value={assignee}
                    onChange={(e) => setAssignee(e.target.value)}
                  >
                    <option value="">Choose staff…</option>
                    {(staff ?? []).map((account) => (
                      <option key={account.email} value={account.email}>
                        {account.displayName} ({account.email})
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    data-testid="task-detail-assign-button"
                    disabled={busy || assignee === ""}
                  >
                    Assign
                  </button>
                </form>
              ) : null}
              {isPM ? (
                <form
                  onSubmit={handleTagsSubmit}
                  data-testid="task-detail-tags-form"
                >
                  <label htmlFor="task-detail-tags-team">Team</label>
                  <select
                    id="task-detail-tags-team"
                    data-testid="task-detail-tags-team"
                    value={tagTeam}
                    onChange={(e) =>
                      setTagTeam(
                        e.target.value as "untagged" | GroundworkTaskTeam,
                      )
                    }
                  >
                    <option value="untagged">Untagged</option>
                    <option value="gardening">Gardening</option>
                    <option value="lawn">Lawn</option>
                  </select>
                  <label htmlFor="task-detail-tags-specialty">
                    Specialty tags (comma-separated)
                  </label>
                  <input
                    id="task-detail-tags-specialty"
                    data-testid="task-detail-tags-specialty"
                    type="text"
                    value={tagSpecialty}
                    onChange={(e) => setTagSpecialty(e.target.value)}
                  />
                  <button
                    type="submit"
                    data-testid="task-detail-tags-submit"
                    disabled={busy}
                  >
                    Update tags
                  </button>
                </form>
              ) : null}
              {isPM ? (
                <form
                  onSubmit={handleZoneSubmit}
                  data-testid="task-detail-zone-form"
                >
                  <label htmlFor="task-detail-zone-select">Zone</label>
                  <select
                    id="task-detail-zone-select"
                    data-testid="task-detail-zone-select"
                    value={zoneChoice}
                    onChange={(e) => setZoneChoice(e.target.value)}
                  >
                    <option value="">No zone</option>
                    {activeZones.map((zone) => (
                      <option key={zone.id} value={zone.id}>
                        {zone.name}
                      </option>
                    ))}
                    {/* §7.17: a retired current zone stays selectable so a
                        save round-trips it instead of silently clearing. */}
                    {zoneChoice !== "" &&
                    !activeZones.some((zone) => zone.id === zoneChoice) ? (
                      <option value={zoneChoice}>
                        {resolveZoneName(zoneChoice)}
                      </option>
                    ) : null}
                  </select>
                  <button
                    type="submit"
                    data-testid="task-detail-zone-submit"
                    disabled={busy}
                  >
                    Update zone
                  </button>
                </form>
              ) : null}
            </div>
          ) : null}
          {showComplete && completeOpen ? (
            <form
              data-testid="task-detail-complete-form"
              onSubmit={(event) => void handleCompleteSubmit(event)}
            >
              <label htmlFor="task-detail-complete-note">
                Completion note (optional)
              </label>
              <textarea
                id="task-detail-complete-note"
                data-testid="task-detail-complete-note"
                value={completeNote}
                onChange={(event) => setCompleteNote(event.target.value)}
              />
              <label htmlFor="task-detail-complete-photo">
                Completion photo (optional)
              </label>
              <input
                id="task-detail-complete-photo"
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                disabled={busy || compressing}
                data-testid="task-detail-complete-photo-input"
                onChange={(event) => void handleCompletePhotoChange(event)}
              />
              <p data-testid="task-detail-complete-photo-hint">
                {completePhotos.length === 0
                  ? "Optional — a photo is encouraged but not required."
                  : `Attached ${completePhotos.length} of ${TASK_PHOTO_MAX_COUNT}.`}
              </p>
              {completePhotos.length === 0 ? null : (
                <ul data-testid="task-detail-complete-photo-list">
                  {completePhotos.map((entry, index) => (
                    <li
                      key={`${entry.photo.filename}-${index}`}
                      data-testid="task-detail-complete-photo-item"
                    >
                      {entry.photo.filename} —{" "}
                      {Math.round(entry.photo.bytes.length / 1024)} KB —{" "}
                      {entry.size.width}×{entry.size.height}
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="submit"
                data-testid="task-detail-complete-submit"
                disabled={busy || compressing}
              >
                Save completion
              </button>
              <button
                type="button"
                data-testid="task-detail-complete-cancel"
                disabled={busy}
                onClick={() => setCompleteOpen(false)}
              >
                Cancel
              </button>
            </form>
          ) : null}

          <h2 data-testid="task-detail-history-heading">History</h2>
          {events === null || summaries === null ? null : (
            <ol data-testid="task-detail-history">
              {/* Oldest → newest, the seam's order (§7.4). */}
              {events.map((event, index) => (
                <li key={event.id} data-testid="task-event">
                  <p data-testid="task-event-line">
                    <strong data-testid="task-event-type">
                      {event.type}
                    </strong>
                    {" — "}
                    <span data-testid="task-event-at">
                      {formatTaskDate(event.at)}
                    </span>
                    {" — by "}
                    <span data-testid="task-event-actor">
                      {resolveName(event.actorId)}
                    </span>
                  </p>
                  {summaries[index] !== undefined &&
                  summaries[index] !== null ? (
                    <p data-testid="task-event-summary">
                      {summaries[index]}
                    </p>
                  ) : null}
                  {event.type === "completed" &&
                  (event.payload.photoRefs ?? []).length > 0
                    ? (event.payload.photoRefs ?? []).map((ref, photoIndex) => (
                        <img
                          key={photoIndex}
                          src={ref}
                          alt={`Completion photo ${photoIndex + 1} for this task`}
                          data-testid="task-event-photo"
                        />
                      ))
                    : null}
                </li>
              ))}
            </ol>
          )}
        </>
      ) : null}
    </section>
  );
}
