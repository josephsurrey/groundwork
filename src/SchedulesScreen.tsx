import { useCallback, useEffect, useMemo, useState } from "react";
import { data } from "./data";
import { GROUNDWORK_SCHEDULE_WEEKDAYS } from "./data/schedule-types";
import type {
  GroundworkSchedule,
  GroundworkScheduleWeekday,
  GroundworkSchedules,
} from "./data/schedule-types";
import type {
  GroundworkSession,
  GroundworkTask,
  GroundworkTaskTeam,
  GroundworkTasks,
} from "./data/types";
import { taskDetailHash } from "./routes";
import {
  AHEAD_HORIZON_WEEKS,
  aheadHorizon,
  aheadWeeks,
  localToday,
  WEEKDAY_LABELS,
  recurrenceSummary,
} from "./schedule-view";

interface SchedulesScreenProps {
  session: GroundworkSession;
  /** Injectable for tests; defaults to the app's data layer. */
  schedules?: GroundworkSchedules;
  tasks?: GroundworkTasks;
  /**
   * The horizon anchor as a local date (YYYY-MM-DD) — injectable so the
   * ahead view's tests stay deterministic; defaults to the device's
   * today (local calendar date, §8).
   */
  today?: string;
}

/**
 * One schedule form's editable state; `id` is null for create, the
 * schedule's id for edit (§7.17 correct-forward). `team` uses "" for the
 * untagged option — create omits the tag, edit maps "" to the seam's
 * explicit `null` clear (the updateTaskTags convention).
 */
interface ScheduleFormState {
  id: string | null;
  title: string;
  team: "" | GroundworkTaskTeam;
  specialtyTags: string;
  seasonStart: string;
  seasonEnd: string;
  intervalWeeks: string;
  weekdays: GroundworkScheduleWeekday[];
}

const EMPTY_FORM: ScheduleFormState = {
  id: null,
  title: "",
  team: "",
  specialtyTags: "",
  seasonStart: "",
  seasonEnd: "",
  intervalWeeks: "1",
  weekdays: [],
};

function toFormState(schedule: GroundworkSchedule): ScheduleFormState {
  return {
    id: schedule.id,
    title: schedule.title,
    team: schedule.team ?? "",
    specialtyTags: (schedule.specialtyTags ?? []).join(", "),
    seasonStart: schedule.seasonStart,
    seasonEnd: schedule.seasonEnd,
    intervalWeeks: String(schedule.intervalWeeks),
    weekdays: [...schedule.weekdays],
  };
}

function formReady(form: ScheduleFormState): boolean {
  return (
    form.title.trim().length > 0 &&
    form.seasonStart.length > 0 &&
    form.seasonEnd.length > 0 &&
    Number.isInteger(Number(form.intervalWeeks)) &&
    Number(form.intervalWeeks) >= 1 &&
    Number(form.intervalWeeks) <= 52 &&
    form.weekdays.length > 0
  );
}

/**
 * Schedules screen (F-063, §8/M6): the village's seasonal recurring
 * schedules plus the generated-tasks-ahead view on one screen. Schedules
 * are PM-managed config (the F-045 zones gating model): the seam enforces
 * the role, this screen only hides the manage controls from non-PMs (the
 * fail-closed pattern) — everyone signed in reads the list and the ahead
 * view. Schedules are online-managed, so every write surfaces the seam's
 * deterministic `unavailable` refusal offline (deliverable 3); the ahead
 * view reads generated tasks through the ordinary task read path and keeps
 * rendering offline. After every action the screen refetches through the
 * seam — the seam's truth, never optimistic guesses (the F-004 honesty
 * rule the board uses).
 */
export default function SchedulesScreen({
  session,
  schedules = data.schedules,
  tasks = data.tasks,
  today,
}: SchedulesScreenProps) {
  const isPM = session.user.role === "property-manager";
  const horizon = useMemo(
    () => aheadHorizon(today ?? localToday()),
    [today],
  );

  const [activeSchedules, setActiveSchedules] = useState<
    GroundworkSchedule[] | null
  >(null);
  /**
   * §7.17 soft-retire keeps retired schedules resolvable by id, but the
   * seam's active-only listing drops them — the records a retire action
   * returned stay listed below (marked Retired) for this session, so the
   * PM sees the consequence of the retire instead of the row vanishing.
   */
  const [retiredSeen, setRetiredSeen] = useState<GroundworkSchedule[]>([]);
  const [ahead, setAhead] = useState<GroundworkTask[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [aheadError, setAheadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<ScheduleFormState | null>(null);

  /** One load = one schedules read + one ahead-view read, both via the seam. */
  const load = useCallback(async () => {
    const [scheduleResult, queueResult] = await Promise.all([
      schedules.listSchedules(),
      tasks.listQueues({ includeDone: true }),
    ]);
    // The ahead view reads generated tasks through the ordinary task read
    // path (deliverable 2) — it renders even when the schedules read
    // refuses offline (deliverable 3: materialized tasks are tasks).
    setAhead(queueResult.ok ? queueResult.tasks : null);
    setAheadError(queueResult.ok ? null : queueResult.message);
    if (scheduleResult.ok) {
      setActiveSchedules(scheduleResult.schedules);
      setLoadError(null);
    } else {
      setActiveSchedules(null);
      setLoadError(scheduleResult.message);
    }
  }, [schedules, tasks]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Shared mutation runner: one busy gate, one refusal surface; a stale
   * confirmation is dropped before every attempt (a refusal must never sit
   * beside a success text — the F-008 tester rule). Returns the seam's raw
   * result, or null when the busy gate swallowed the attempt.
   */
  async function runMutation<T extends { ok: boolean }>(
    action: () => Promise<T>,
  ): Promise<T | null> {
    if (busy) return null;
    setBusy(true);
    setActionError(null);
    setConfirmation(null);
    try {
      return await action();
    } finally {
      setBusy(false);
    }
  }

  function openCreate() {
    setActionError(null);
    setConfirmation(null);
    setForm(EMPTY_FORM);
  }

  function openEdit(schedule: GroundworkSchedule) {
    setActionError(null);
    setConfirmation(null);
    setForm(toFormState(schedule));
  }

  function toggleWeekday(weekday: GroundworkScheduleWeekday, checked: boolean) {
    setForm((current) => {
      if (current === null) return current;
      const weekdays = checked
        ? [...current.weekdays, weekday]
        : current.weekdays.filter((day) => day !== weekday);
      return { ...current, weekdays };
    });
  }

  async function handleSave() {
    if (form === null) return;
    // Plain locals so the seam call's closures see narrowed values.
    const id = form.id;
    const title = form.title;
    const team = form.team;
    const specialtyTags = form.specialtyTags
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const seasonStart = form.seasonStart;
    const seasonEnd = form.seasonEnd;
    const intervalWeeks = Number(form.intervalWeeks);
    const weekdays = [...form.weekdays].sort((a, b) => a - b);

    if (id === null) {
      const result = await runMutation(() =>
        schedules.createSchedule({
          title,
          ...(team === "" ? {} : { team }),
          ...(specialtyTags.length > 0 ? { specialtyTags } : {}),
          seasonStart,
          seasonEnd,
          intervalWeeks,
          weekdays,
        }),
      );
      if (result === null) return;
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setConfirmation("Schedule created");
    } else {
      const result = await runMutation(() =>
        schedules.updateSchedule(id, {
          title,
          team: team === "" ? null : team,
          specialtyTags,
          seasonStart,
          seasonEnd,
          intervalWeeks,
          weekdays,
        }),
      );
      if (result === null) return;
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setConfirmation("Schedule updated");
    }
    setForm(null);
    await load();
  }

  async function handleRetire(schedule: GroundworkSchedule) {
    const result = await runMutation(() => schedules.retireSchedule(schedule.id));
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setRetiredSeen((seen) =>
      seen.some((row) => row.id === result.schedule.id)
        ? seen
        : [...seen, result.schedule],
    );
    setConfirmation(`${result.schedule.title} retired`);
    await load();
  }

  async function handleGenerate(schedule: GroundworkSchedule) {
    const result = await runMutation(() =>
      schedules.runScheduleGeneration({
        scheduleId: schedule.id,
        fromDate: horizon.from,
        toDate: horizon.to,
        // Deterministic per-schedule run id (F-063 deliverable 4): the
        // seam's idempotence key is (scheduleId, runId), so re-running the
        // same horizon never duplicates instances — the run only fills
        // occurrences the schedule has not materialized yet.
        runId: `auto-${schedule.id}`,
      }),
    );
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setConfirmation(
      result.skipped > 0
        ? `Generated ${result.generated.length} tasks (${result.skipped} already generated)`
        : `Generated ${result.generated.length} tasks`,
    );
    await load();
  }

  const weeks = ahead !== null ? aheadWeeks(ahead, horizon) : null;

  return (
    <section data-testid="schedules-screen" aria-labelledby="schedules-heading">
      <h1 id="schedules-heading">Schedules</h1>
      {loadError !== null ? (
        <p role="alert" data-testid="schedules-load-error">
          {loadError}
        </p>
      ) : null}
      {actionError !== null ? (
        <p role="alert" data-testid="schedules-action-error">
          {actionError}
        </p>
      ) : null}
      {confirmation !== null ? (
        <p role="status" data-testid="schedules-confirmation">
          {confirmation}
        </p>
      ) : null}
      {isPM && form === null ? (
        <p data-testid="schedules-controls">
          <button
            type="button"
            data-testid="schedule-new"
            onClick={openCreate}
            disabled={busy}
          >
            New schedule
          </button>
        </p>
      ) : null}
      {form !== null ? (
        <fieldset data-testid="schedule-form">
          <legend>{form.id === null ? "New schedule" : "Edit schedule"}</legend>
          <label htmlFor="schedule-title-input">Name</label>
          <input
            id="schedule-title-input"
            data-testid="schedule-title-input"
            value={form.title}
            onChange={(event) =>
              setForm({ ...form, title: event.target.value })
            }
          />
          <label htmlFor="schedule-team-select">Team</label>
          <select
            id="schedule-team-select"
            data-testid="schedule-team-select"
            value={form.team}
            onChange={(event) =>
              setForm({
                ...form,
                team: event.target.value as ScheduleFormState["team"],
              })
            }
          >
            <option value="">Untagged</option>
            <option value="gardening">Gardening</option>
            <option value="lawn">Lawn</option>
          </select>
          <label htmlFor="schedule-tags-input">
            Specialty tags (comma-separated)
          </label>
          <input
            id="schedule-tags-input"
            data-testid="schedule-tags-input"
            value={form.specialtyTags}
            onChange={(event) =>
              setForm({ ...form, specialtyTags: event.target.value })
            }
          />
          <label htmlFor="schedule-season-start">Season start</label>
          <input
            type="date"
            id="schedule-season-start"
            data-testid="schedule-season-start"
            value={form.seasonStart}
            onChange={(event) =>
              setForm({ ...form, seasonStart: event.target.value })
            }
          />
          <label htmlFor="schedule-season-end">Season end</label>
          <input
            type="date"
            id="schedule-season-end"
            data-testid="schedule-season-end"
            value={form.seasonEnd}
            onChange={(event) =>
              setForm({ ...form, seasonEnd: event.target.value })
            }
          />
          <label htmlFor="schedule-interval-input">Every N weeks</label>
          <input
            type="number"
            id="schedule-interval-input"
            data-testid="schedule-interval-input"
            min="1"
            max="52"
            value={form.intervalWeeks}
            onChange={(event) =>
              setForm({ ...form, intervalWeeks: event.target.value })
            }
          />
          <fieldset data-testid="schedule-weekdays">
            <legend>Weekdays</legend>
            {GROUNDWORK_SCHEDULE_WEEKDAYS.map((weekday) => (
              <span key={weekday}>
                <input
                  type="checkbox"
                  id={`schedule-weekday-${weekday}`}
                  data-testid={`schedule-weekday-${weekday}`}
                  checked={form.weekdays.includes(weekday)}
                  onChange={(event) =>
                    toggleWeekday(weekday, event.target.checked)
                  }
                />
                <label htmlFor={`schedule-weekday-${weekday}`}>
                  {WEEKDAY_LABELS[weekday - 1]}
                </label>
              </span>
            ))}
          </fieldset>
          <button
            type="button"
            data-testid="schedule-save"
            onClick={handleSave}
            disabled={!formReady(form) || busy}
          >
            Save
          </button>
          <button
            type="button"
            data-testid="schedule-cancel"
            onClick={() => setForm(null)}
            disabled={busy}
          >
            Cancel
          </button>
        </fieldset>
      ) : null}
      <h2 data-testid="schedule-list-heading">Schedules</h2>
      {activeSchedules === null && loadError === null ? (
        <p data-testid="schedule-list-loading">Loading schedules…</p>
      ) : null}
      {activeSchedules !== null &&
      activeSchedules.length === 0 &&
      retiredSeen.length === 0 ? (
        <p data-testid="schedule-list-empty">No schedules defined yet.</p>
      ) : null}
      <ul data-testid="schedule-list">
        {(activeSchedules ?? []).map((schedule) => (
          <ScheduleRow
            key={schedule.id}
            schedule={schedule}
            retired={false}
            isPM={isPM}
            busy={busy}
            onEdit={openEdit}
            onRetire={handleRetire}
            onGenerate={handleGenerate}
          />
        ))}
        {retiredSeen.map((schedule) => (
          <ScheduleRow
            key={schedule.id}
            schedule={schedule}
            retired={true}
            isPM={isPM}
            busy={busy}
            onEdit={openEdit}
            onRetire={handleRetire}
            onGenerate={handleGenerate}
          />
        ))}
      </ul>

      <h2 data-testid="ahead-heading">Generated tasks ahead</h2>
      <p data-testid="ahead-horizon">
        Next {AHEAD_HORIZON_WEEKS} weeks: {horizon.from} to {horizon.to}
      </p>
      {aheadError !== null ? (
        <p role="alert" data-testid="ahead-error">
          {aheadError}
        </p>
      ) : null}
      {ahead !== null && weeks !== null && weeks.length === 0 ? (
        <p data-testid="ahead-empty">
          No generated tasks in the next {AHEAD_HORIZON_WEEKS} weeks.
        </p>
      ) : null}
      {(weeks ?? []).map((week) => (
        <section
          key={week.weekStart}
          data-testid={`ahead-week-${week.weekStart}`}
          aria-labelledby={`ahead-week-${week.weekStart}-heading`}
        >
          <h3 id={`ahead-week-${week.weekStart}-heading`}>
            Week of {week.weekStart}
          </h3>
          <ul data-testid={`ahead-week-${week.weekStart}-list`}>
            {week.tasks.map((task) => (
              <li key={task.id} data-testid="ahead-task">
                <p data-testid="ahead-task-description">
                  {/* F-023 convention: every row deep-links into the task's
                      detail view, where the full record lives. */}
                  <a
                    href={taskDetailHash(task.id)}
                    data-testid="ahead-task-link"
                  >
                    {task.description}
                  </a>
                </p>
                <p>
                  <span data-testid="ahead-task-date">{task.scheduledFor}</span>
                  {" — "}
                  <span data-testid="ahead-task-status">{task.status}</span>
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

interface ScheduleRowProps {
  schedule: GroundworkSchedule;
  retired: boolean;
  isPM: boolean;
  busy: boolean;
  onEdit(schedule: GroundworkSchedule): void;
  onRetire(schedule: GroundworkSchedule): Promise<void>;
  onGenerate(schedule: GroundworkSchedule): Promise<void>;
}

/**
 * One schedule row: title, team/specialty line, season window, recurrence
 * summary, and active/retired status (deliverable 1's listing). PM-only
 * controls render only where they may be used: edit + retire on every
 * active row, Generate now on active rows only (a retired schedule refuses
 * generation at the seam — a row never shows a dead button, the board's
 * convention). Retired rows keep Edit (§7.17 correct-forward; the zones
 * precedent: retired stays editable).
 */
function ScheduleRow({
  schedule,
  retired,
  isPM,
  busy,
  onEdit,
  onRetire,
  onGenerate,
}: ScheduleRowProps) {
  return (
    <li data-testid={`schedule-row-${schedule.id}`}>
      <h3 data-testid={`schedule-row-${schedule.id}-title`}>
        {schedule.title}
      </h3>
      <p data-testid={`schedule-row-${schedule.id}-detail`}>
        <span data-testid={`schedule-row-${schedule.id}-status`}>
          {retired ? "Retired" : "Active"}
        </span>
        {" — Team: "}
        {schedule.team === undefined ? "untagged" : schedule.team}
        {schedule.specialtyTags !== undefined &&
        schedule.specialtyTags.length > 0
          ? ` — Specialty: ${schedule.specialtyTags.join(", ")}`
          : ""}
      </p>
      <p data-testid={`schedule-row-${schedule.id}-season`}>
        Season: {schedule.seasonStart} to {schedule.seasonEnd}
      </p>
      <p data-testid={`schedule-row-${schedule.id}-recurrence`}>
        {recurrenceSummary(schedule)}
      </p>
      {isPM ? (
        <p data-testid={`schedule-row-${schedule.id}-controls`}>
          <button
            type="button"
            data-testid={`schedule-edit-${schedule.id}`}
            onClick={() => onEdit(schedule)}
            disabled={busy}
          >
            Edit
          </button>
          {retired ? null : (
            <button
              type="button"
              data-testid={`schedule-generate-${schedule.id}`}
              onClick={() => void onGenerate(schedule)}
              disabled={busy}
            >
              Generate now
            </button>
          )}
          {retired ? null : (
            <button
              type="button"
              data-testid={`schedule-retire-${schedule.id}`}
              onClick={() => void onRetire(schedule)}
              disabled={busy}
            >
              Retire
            </button>
          )}
        </p>
      ) : null}
    </li>
  );
}
