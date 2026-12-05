import type { GroundworkSchedule } from "./data/schedule-types";
import { recurrenceSummary } from "./schedule-view";

interface ScheduleRowProps {
  schedule: GroundworkSchedule;
  retired: boolean;
  isPM: boolean;
  busy: boolean;
  onEdit(schedule: GroundworkSchedule): void;
  onRetire(schedule: GroundworkSchedule): Promise<void>;
  onGenerate(schedule: GroundworkSchedule): Promise<void>;
  /** F-064: members propose changes (the PM edits directly). */
  onProposeChange(schedule: GroundworkSchedule): void;
}

/**
 * One schedule row (F-063, extracted from the screen in F-064 to keep the
 * module budget): title, team/specialty line, season window, recurrence
 * summary, and active/retired status (deliverable 1's listing). PM-only
 * controls render only where they may be used: edit + retire on every
 * active row, Generate now on active rows only (a retired schedule refuses
 * generation at the seam — a row never shows a dead button, the board's
 * convention). Retired rows keep Edit (§7.17 correct-forward; the zones
 * precedent: retired stays editable). Non-PM rows carry the F-064 "Propose
 * change" affordance on active rows only (members don't write schedules
 * directly, §8; members never see retired rows today — the active-only
 * listing, F-063 — so the affordance is hidden where it could never be
 * used, the same no-dead-button rule).
 */
export default function ScheduleRow({
  schedule,
  retired,
  isPM,
  busy,
  onEdit,
  onRetire,
  onGenerate,
  onProposeChange,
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
      {!isPM && !retired ? (
        <p data-testid={`schedule-row-${schedule.id}-proposal-controls`}>
          <button
            type="button"
            data-testid={`schedule-propose-change-${schedule.id}`}
            onClick={() => onProposeChange(schedule)}
            disabled={busy}
          >
            Propose change
          </button>
        </p>
      ) : null}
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
