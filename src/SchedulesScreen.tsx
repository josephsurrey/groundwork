import { useCallback, useEffect, useMemo, useState } from "react";
import { data } from "./data";
import { GROUNDWORK_SCHEDULE_WEEKDAYS } from "./data/schedule-types";
import type {
  GroundworkNewSchedule,
  GroundworkSchedule,
  GroundworkScheduleUpdate,
  GroundworkScheduleWeekday,
  GroundworkSchedules,
} from "./data/schedule-types";
import type {
  GroundworkNewProposal,
  GroundworkProposal,
  GroundworkProposals,
} from "./data/proposal-types";
import AheadView from "./AheadView";
import ProposalsSection from "./ProposalsSection";
import type { ProposalFormState } from "./ProposalsSection";
import {
  EMPTY_PROPOSAL_FORM,
  proposalFormFromSchedule,
} from "./ProposalsSection";
import ScheduleRow from "./ScheduleRow";
import type {
  GroundworkSession,
  GroundworkTask,
  GroundworkTaskTeam,
  GroundworkTasks,
} from "./data/types";
import { aheadHorizon, localToday, WEEKDAY_LABELS } from "./schedule-view";

interface SchedulesScreenProps {
  session: GroundworkSession;
  /** Injectable for tests; defaults to the app's data layer. */
  schedules?: GroundworkSchedules;
  /** Injectable for tests; defaults to the app's data layer (F-064). */
  proposals?: GroundworkProposals;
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
 * rule the board uses). F-064 adds the member-proposals section (members
 * propose new schedules or changes; the PM approves or rejects with an
 * audited reason) — the same fail-closed, online-managed pattern.
 */
export default function SchedulesScreen({
  session,
  schedules = data.schedules,
  proposals = data.proposals,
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
  const [proposalList, setProposalList] = useState<GroundworkProposal[] | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [proposalLoadError, setProposalLoadError] = useState<string | null>(
    null,
  );
  const [aheadError, setAheadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<ScheduleFormState | null>(null);
  const [proposalForm, setProposalForm] = useState<ProposalFormState | null>(
    null,
  );

  /**
   * One load = one schedules read + one proposals read + one ahead-view
   * read, all via the seam. Proposals are online-managed (F-064), so their
   * read may refuse offline — the refusal surfaces in the proposals
   * section without taking the schedules list down with it.
   */
  const load = useCallback(async () => {
    const [scheduleResult, proposalResult, queueResult] = await Promise.all([
      schedules.listSchedules(),
      proposals.listProposals(),
      tasks.listQueues({ includeDone: true }),
    ]);
    // The ahead view reads generated tasks through the ordinary task read
    // path (deliverable 2) — it renders even when the schedules read
    // refuses offline (deliverable 3: materialized tasks are tasks).
    setAhead(queueResult.ok ? queueResult.tasks : null);
    setAheadError(queueResult.ok ? null : queueResult.message);
    setProposalList(proposalResult.ok ? proposalResult.proposals : null);
    setProposalLoadError(proposalResult.ok ? null : proposalResult.message);
    if (scheduleResult.ok) {
      setActiveSchedules(scheduleResult.schedules);
      setLoadError(null);
    } else {
      setActiveSchedules(null);
      setLoadError(scheduleResult.message);
    }
  }, [schedules, proposals, tasks]);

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
    setProposalForm(null); // only one form open at a time
    setForm(EMPTY_FORM);
  }

  function openEdit(schedule: GroundworkSchedule) {
    setActionError(null);
    setConfirmation(null);
    setProposalForm(null); // only one form open at a time
    setForm(toFormState(schedule));
  }

  function openProposalNew() {
    setActionError(null);
    setConfirmation(null);
    setForm(null); // only one form open at a time
    setProposalForm(EMPTY_PROPOSAL_FORM);
  }

  function openProposalChange(schedule: GroundworkSchedule) {
    setActionError(null);
    setConfirmation(null);
    setForm(null); // only one form open at a time
    setProposalForm(proposalFormFromSchedule(schedule));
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

  function toggleProposalWeekday(
    weekday: GroundworkScheduleWeekday,
    checked: boolean,
  ) {
    setProposalForm((current) => {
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

  /**
   * The proposal form's fields as the createProposal input (F-064): a full
   * schedule definition for `new`, a partial update for `change` — the
   * same team/tags semantics the PM's save uses (the "" untagged option
   * maps to the seam's explicit null clear on changes).
   */
  async function handleProposalSave() {
    if (proposalForm === null) return;
    // Plain locals so the seam call's closures see narrowed values.
    const targetScheduleId = proposalForm.targetScheduleId;
    const kind = targetScheduleId === null ? "new" : "change";
    const title = proposalForm.title;
    const team = proposalForm.team;
    const specialtyTags = proposalForm.specialtyTags
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const seasonStart = proposalForm.seasonStart;
    const seasonEnd = proposalForm.seasonEnd;
    const intervalWeeks = Number(proposalForm.intervalWeeks);
    const weekdays = [...proposalForm.weekdays].sort((a, b) => a - b);

    const input: GroundworkNewProposal =
      kind === "new"
        ? {
            kind,
            payload: {
              title,
              ...(team === "" ? {} : { team }),
              ...(specialtyTags.length > 0 ? { specialtyTags } : {}),
              seasonStart,
              seasonEnd,
              intervalWeeks,
              weekdays,
            } satisfies GroundworkNewSchedule,
          }
        : {
            kind,
            targetScheduleId: targetScheduleId ?? undefined,
            payload: {
              title,
              team: team === "" ? null : team,
              specialtyTags,
              seasonStart,
              seasonEnd,
              intervalWeeks,
              weekdays,
            } satisfies GroundworkScheduleUpdate,
          };
    const result = await runMutation(() => proposals.createProposal(input));
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setConfirmation(kind === "new" ? "Proposal submitted" : "Change proposed");
    setProposalForm(null);
    await load();
  }

  /** PM-only at the seam; approval applies through the F-062 methods. */
  async function handleProposalApprove(proposal: GroundworkProposal) {
    const result = await runMutation(() =>
      proposals.approveProposal(proposal.id),
    );
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setConfirmation(
      result.schedule !== undefined
        ? `Proposal approved — ${result.schedule.title} ${
            proposal.kind === "new" ? "created" : "updated"
          }`
        : "Proposal approved",
    );
    await load();
  }

  /** PM-only at the seam; the rejection records the reason (§7.17). */
  async function handleProposalReject(
    proposal: GroundworkProposal,
    reason: string,
  ) {
    const result = await runMutation(() =>
      proposals.rejectProposal(proposal.id, reason),
    );
    if (result === null) return;
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setConfirmation("Proposal rejected");
    await load();
  }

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
            onProposeChange={openProposalChange}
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
            onProposeChange={openProposalChange}
          />
        ))}
      </ul>

      {/*
        F-064: member proposals + PM decisions — the section renders only
        what the seam returned; the seam enforces role and visibility.
      */}
      <ProposalsSection
        list={proposalList}
        loadError={proposalLoadError}
        isPM={isPM}
        busy={busy}
        form={proposalForm}
        onOpenNew={openProposalNew}
        onChangeForm={setProposalForm}
        onToggleWeekday={toggleProposalWeekday}
        onSave={handleProposalSave}
        onCancel={() => setProposalForm(null)}
        onApprove={handleProposalApprove}
        onReject={handleProposalReject}
      />

      <AheadView horizon={horizon} ahead={ahead} aheadError={aheadError} />
    </section>
  );
}

