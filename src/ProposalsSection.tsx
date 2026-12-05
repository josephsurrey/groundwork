import { useState } from "react";
import { GROUNDWORK_SCHEDULE_WEEKDAYS } from "./data/schedule-types";
import type {
  GroundworkSchedule,
  GroundworkScheduleWeekday,
} from "./data/schedule-types";
import type {
  GroundworkProposal,
  GroundworkProposalStatus,
} from "./data/proposal-types";
import type { GroundworkTaskTeam } from "./data/types";
import { WEEKDAY_LABELS } from "./schedule-view";

/**
 * One proposal form's editable state (F-064); `targetScheduleId` is null
 * for a new-schedule proposal, the schedule's id for a change proposal.
 * The shape mirrors the screen's ScheduleFormState so the form reuses the
 * schedule fields (spec deliverable 3).
 */
export interface ProposalFormState {
  targetScheduleId: string | null;
  title: string;
  team: "" | GroundworkTaskTeam;
  specialtyTags: string;
  seasonStart: string;
  seasonEnd: string;
  intervalWeeks: string;
  weekdays: GroundworkScheduleWeekday[];
}

export const EMPTY_PROPOSAL_FORM: ProposalFormState = {
  targetScheduleId: null,
  title: "",
  team: "",
  specialtyTags: "",
  seasonStart: "",
  seasonEnd: "",
  intervalWeeks: "1",
  weekdays: [],
};

/** A change proposal's form starts from the schedule's current fields. */
export function proposalFormFromSchedule(
  schedule: GroundworkSchedule,
): ProposalFormState {
  return {
    targetScheduleId: schedule.id,
    title: schedule.title,
    team: schedule.team ?? "",
    specialtyTags: (schedule.specialtyTags ?? []).join(", "),
    seasonStart: schedule.seasonStart,
    seasonEnd: schedule.seasonEnd,
    intervalWeeks: String(schedule.intervalWeeks),
    weekdays: [...schedule.weekdays],
  };
}

export function proposalFormReady(form: ProposalFormState): boolean {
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

const STATUS_TEXT: Record<GroundworkProposalStatus, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
};

interface ProposalsSectionProps {
  /** The seam's listing (members see their own + pending; the PM all). */
  list: GroundworkProposal[] | null;
  /** The listing refusal (e.g. offline) — rendered as the section's alert. */
  loadError: string | null;
  isPM: boolean;
  busy: boolean;
  form: ProposalFormState | null;
  onOpenNew(): void;
  onChangeForm(form: ProposalFormState): void;
  onToggleWeekday(weekday: GroundworkScheduleWeekday, checked: boolean): void;
  onSave(): void;
  onCancel(): void;
  onApprove(proposal: GroundworkProposal): void;
  onReject(proposal: GroundworkProposal, reason: string): void;
}

/**
 * The schedules screen's proposals section (F-064, §8/M6): a "Propose"
 * affordance for members (the form reuses the schedule fields), the
 * pending-proposals list for the PM with approve/reject + reason, and each
 * proposal's status visible to its proposer. The section renders only what
 * the seam returned — the seam enforces role and visibility (the
 * fail-closed pattern); this is display + form plumbing only.
 */
export default function ProposalsSection({
  list,
  loadError,
  isPM,
  busy,
  form,
  onOpenNew,
  onChangeForm,
  onToggleWeekday,
  onSave,
  onCancel,
  onApprove,
  onReject,
}: ProposalsSectionProps) {
  return (
    <section data-testid="proposals-section" aria-labelledby="proposals-heading">
      <h2 id="proposals-heading" data-testid="proposals-heading">
        Proposals
      </h2>
      {loadError !== null ? (
        <p role="alert" data-testid="proposals-load-error">
          {loadError}
        </p>
      ) : null}
      {form === null ? (
        <p data-testid="proposals-controls">
          <button
            type="button"
            data-testid="proposal-new"
            onClick={onOpenNew}
            disabled={busy}
          >
            Propose schedule
          </button>
        </p>
      ) : null}
      {form !== null ? (
        <fieldset data-testid="proposal-form">
          <legend>
            {form.targetScheduleId === null
              ? "Propose schedule"
              : "Propose change"}
          </legend>
          <label htmlFor="proposal-title-input">Name</label>
          <input
            id="proposal-title-input"
            data-testid="proposal-title-input"
            value={form.title}
            onChange={(event) =>
              onChangeForm({ ...form, title: event.target.value })
            }
          />
          <label htmlFor="proposal-team-select">Team</label>
          <select
            id="proposal-team-select"
            data-testid="proposal-team-select"
            value={form.team}
            onChange={(event) =>
              onChangeForm({
                ...form,
                team: event.target.value as ProposalFormState["team"],
              })
            }
          >
            <option value="">Untagged</option>
            <option value="gardening">Gardening</option>
            <option value="lawn">Lawn</option>
          </select>
          <label htmlFor="proposal-tags-input">
            Specialty tags (comma-separated)
          </label>
          <input
            id="proposal-tags-input"
            data-testid="proposal-tags-input"
            value={form.specialtyTags}
            onChange={(event) =>
              onChangeForm({ ...form, specialtyTags: event.target.value })
            }
          />
          <label htmlFor="proposal-season-start">Season start</label>
          <input
            type="date"
            id="proposal-season-start"
            data-testid="proposal-season-start"
            value={form.seasonStart}
            onChange={(event) =>
              onChangeForm({ ...form, seasonStart: event.target.value })
            }
          />
          <label htmlFor="proposal-season-end">Season end</label>
          <input
            type="date"
            id="proposal-season-end"
            data-testid="proposal-season-end"
            value={form.seasonEnd}
            onChange={(event) =>
              onChangeForm({ ...form, seasonEnd: event.target.value })
            }
          />
          <label htmlFor="proposal-interval-input">Every N weeks</label>
          <input
            type="number"
            id="proposal-interval-input"
            data-testid="proposal-interval-input"
            min="1"
            max="52"
            value={form.intervalWeeks}
            onChange={(event) =>
              onChangeForm({ ...form, intervalWeeks: event.target.value })
            }
          />
          <fieldset data-testid="proposal-weekdays">
            <legend>Weekdays</legend>
            {GROUNDWORK_SCHEDULE_WEEKDAYS.map((weekday) => (
              <span key={weekday}>
                <input
                  type="checkbox"
                  id={`proposal-weekday-${weekday}`}
                  data-testid={`proposal-weekday-${weekday}`}
                  checked={form.weekdays.includes(weekday)}
                  onChange={(event) =>
                    onToggleWeekday(weekday, event.target.checked)
                  }
                />
                <label htmlFor={`proposal-weekday-${weekday}`}>
                  {WEEKDAY_LABELS[weekday - 1]}
                </label>
              </span>
            ))}
          </fieldset>
          <button
            type="button"
            data-testid="proposal-save"
            onClick={onSave}
            disabled={!proposalFormReady(form) || busy}
          >
            Submit proposal
          </button>
          <button
            type="button"
            data-testid="proposal-cancel"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
        </fieldset>
      ) : null}
      <ul data-testid="proposal-list">
        {(list ?? []).map((proposal) => (
          <ProposalRow
            key={proposal.id}
            proposal={proposal}
            isPM={isPM}
            busy={busy}
            onApprove={onApprove}
            onReject={onReject}
          />
        ))}
      </ul>
      {list !== null && list.length === 0 ? (
        <p data-testid="proposal-list-empty">No proposals yet.</p>
      ) : null}
    </section>
  );
}

interface ProposalRowProps {
  proposal: GroundworkProposal;
  isPM: boolean;
  busy: boolean;
  onApprove(proposal: GroundworkProposal): void;
  onReject(proposal: GroundworkProposal, reason: string): void;
}

/**
 * One proposal row: kind, proposed title, proposer, and decision status
 * with the recorded reason, decider, and decision time (§7.17
 * correct-forward — decided rows stay visible to their proposer; the
 * decisionAt audit field renders too, the tester's finding). The PM's
 * approve/reject controls render only on pending rows; rejecting requires
 * a reason (the audit trail, deliverable 2).
 */
function ProposalRow({
  proposal,
  isPM,
  busy,
  onApprove,
  onReject,
}: ProposalRowProps) {
  const [reason, setReason] = useState("");
  const pending = proposal.status === "pending";
  return (
    <li data-testid={`proposal-row-${proposal.id}`}>
      <p data-testid={`proposal-row-${proposal.id}-summary`}>
        {proposal.kind === "new" ? "New schedule" : "Change"}
        {proposal.payload.title !== undefined
          ? ` — ${proposal.payload.title}`
          : ""}
        {` — by ${proposal.proposer}`}
      </p>
      <p data-testid={`proposal-row-${proposal.id}-status`}>
        {STATUS_TEXT[proposal.status]}
        {proposal.decisionReason !== undefined
          ? ` — ${proposal.decisionReason}`
          : ""}
        {proposal.decisionBy !== undefined
          ? ` — decided by ${proposal.decisionBy}`
          : ""}
        {proposal.decisionAt !== undefined
          ? ` at ${proposal.decisionAt}`
          : ""}
      </p>
      {isPM && pending ? (
        <p data-testid={`proposal-row-${proposal.id}-controls`}>
          <button
            type="button"
            data-testid={`proposal-approve-${proposal.id}`}
            onClick={() => onApprove(proposal)}
            disabled={busy}
          >
            Approve
          </button>
          <input
            data-testid={`proposal-reject-reason-${proposal.id}`}
            aria-label="Rejection reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="button"
            data-testid={`proposal-reject-${proposal.id}`}
            onClick={() => onReject(proposal, reason)}
            disabled={busy || reason.trim().length === 0}
          >
            Reject
          </button>
        </p>
      ) : null}
    </li>
  );
}
