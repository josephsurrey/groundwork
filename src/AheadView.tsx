import type { GroundworkTask } from "./data/types";
import { taskDetailHash } from "./routes";
import { AHEAD_HORIZON_WEEKS, aheadWeeks } from "./schedule-view";
import type { AheadHorizon } from "./schedule-view";

interface AheadViewProps {
  /** The horizon anchor (the screen's injectable today). */
  horizon: AheadHorizon;
  /** The generated tasks from the ordinary task read path, or null. */
  ahead: GroundworkTask[] | null;
  aheadError: string | null;
}

/**
 * The schedules screen's generated-tasks-ahead view (F-063, extracted from
 * the screen in F-064 to keep the module budget): the 4-week horizon, its
 * generated tasks grouped by week, each deep-linking into the task's
 * detail view (the F-023 convention).
 */
export default function AheadView({ horizon, ahead, aheadError }: AheadViewProps) {
  const weeks = ahead !== null ? aheadWeeks(ahead, horizon) : null;
  return (
    <>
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
    </>
  );
}
