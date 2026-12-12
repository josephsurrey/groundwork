/**
 * F-077 digest core (§7.10(c) lines 166–170): the environment-neutral daily
 * digest behind the daily-digest edge function — the two counts the design
 * names (open / overdue), a plain-text body stubbed to text (assertable,
 * spec deliverable 1), and the per-recipient dispatch with recorded
 * sent/skipped outcomes. The deployed Deno wrapper
 * (supabase/functions/daily-digest/index.ts) builds the deps from the
 * service-role client and the Resend-compatible sender, while the stub data
 * layer (src/data/stub.ts) builds them from the in-memory task state and a
 * RECORDING email double: dev/E2E never sends real email (spec deliverable
 * 2). Minimal PII (§7.7): counts and task titles only — the body builder
 * never renders a resident's name, pinned by the tests. Best-effort by
 * design (§3 line 82, the F-076 send-path precedent): every failure is
 * recorded and logged, never thrown into the caller.
 */
import type {
  GroundworkDigestReport,
} from "../data/notification-types";
import type { EmailSender } from "./email-sender";

/** The sliver of a task read the digest computation uses. */
export interface DigestTaskRead {
  description: string;
  status: string;
  /**
   * The task's due date, as a local YYYY-MM-DD calendar date (the F-062
   * generated-task occurrence date — the only due-date field §7.3 defines).
   * Absent/empty = no due date: the task can never be overdue.
   */
  scheduledFor?: string;
  /**
   * The resident requester's name (§7.7 optional field), when the read
   * carries it — present in the fixture reads precisely so the §7.7
   * exclusion is assertable, never rendered.
   */
  residentName?: string;
}

/**
 * One digest recipient the run covers: an enabled account with its role and
 * stored digest preference (absent row = false, the §3 default — the
 * provider applies the default before the run).
 */
export interface DigestCandidate {
  email: string;
  role: string;
  digestEnabled: boolean;
}

/** The two numbers §7.10(c) names. */
export interface DigestCounts {
  open: number;
  overdue: number;
}

/** The digest date's shape: a local YYYY-MM-DD calendar date. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Overdue = due date past, not done (spec deliverable 1): a not-done task
 * whose scheduledFor is a calendar date STRICTLY before `today`. A task due
 * today is open, not overdue (the boundary the fixtures pin); done tasks are
 * excluded from both counts; a task with no due date can only be open.
 */
export function isOverdue(task: DigestTaskRead, today: string): boolean {
  if (task.status === "done") return false;
  const due = task.scheduledFor;
  if (due === undefined || !DATE_PATTERN.test(due)) return false;
  return due < today;
}

/**
 * Computes the digest's two counts from one task read (deliverable 1).
 * Open = not done (new + assigned, §7.4); overdue = the open subset with a
 * past due date — overdue tasks are a subset of open, the morning-check
 * reading of "open/overdue counts".
 */
export function computeDigestCounts(
  tasks: readonly DigestTaskRead[],
  today: string,
): DigestCounts {
  let open = 0;
  let overdue = 0;
  for (const task of tasks) {
    if (task.status === "done") continue;
    open += 1;
    if (isOverdue(task, today)) overdue += 1;
  }
  return { open, overdue };
}

/**
 * Builds the digest's plain-text body (deliverable 1: "plain-text/HTML-lite
 * body stubbed to text"). Carries the two counts as text and the overdue
 * tasks' titles with their due dates — nothing else. §7.7: resident names
 * are never rendered (the tests pin the exclusion against reads that carry
 * them). The subject carries only the app name and the date.
 */
export function buildDigestSubject(date: string): string {
  return `Groundwork daily digest ${date}`;
}

export function buildDigestBody(
  counts: DigestCounts,
  tasks: readonly DigestTaskRead[],
  today: string,
): string {
  const overdue = tasks.filter((task) => isOverdue(task, today));
  const lines = [
    `Groundwork daily digest ${today}`,
    "",
    `Open tasks: ${counts.open}`,
    `Overdue tasks: ${counts.overdue}`,
    "",
  ];
  if (overdue.length === 0) {
    lines.push("Overdue work: none.");
  } else {
    lines.push("Overdue work:");
    for (const task of overdue) {
      lines.push(`- ${task.description} (due ${task.scheduledFor})`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export interface DailyDigestDeps {
  /** The run's clock (mocked in tests); the digest date is its ISO date. */
  now(): string;
  /** The recipients the run covers (scheduled: every enabled account;
   * test: the caller), with their resolved digest preference. */
  listDigestCandidates(): Promise<DigestCandidate[]>;
  /** The task read the counts compute from (service role / in-memory). */
  listTasks(): Promise<DigestTaskRead[]>;
  /** Whether an email provider is configured (deliverable 4: absent env →
   * every recipient records `skipped: no-provider`, never a throw). */
  emailConfigured(): boolean;
  sender: EmailSender;
  /** Where failures land (deploy-side observability); default silent. */
  log?(message: string): void;
}

/** The property-manager role literal (§7.2 — the digest goes to the PM). */
const PROPERTY_MANAGER_ROLE = "property-manager";

/** Skip reasons recorded per recipient (spec deliverable 3). */
const SKIP_REASONS = {
  noProvider: "no-provider",
  notPropertyManager: "not-property-manager",
  digestOff: "digest-off",
  noEmail: "no-email",
  sendFailed: "send-failed",
} as const;

/**
 * Runs one digest pass over the candidates (deliverable 3). Best-effort by
 * design: the report carries everything (counts, per-recipient sent/skipped
 * outcomes, logged errors) and this function never throws — a scheduled
 * job's failure never affects app serving (§3 line 82, the F-076 invariant).
 */
export async function runDailyDigest(
  deps: DailyDigestDeps,
): Promise<GroundworkDigestReport> {
  const date = deps.now().slice(0, 10);
  const report: GroundworkDigestReport = {
    date,
    openCount: 0,
    overdueCount: 0,
    entries: [],
    errors: [],
  };
  try {
    const tasks = await deps.listTasks();
    const counts = computeDigestCounts(tasks, date);
    report.openCount = counts.open;
    report.overdueCount = counts.overdue;
    const candidates = await deps.listDigestCandidates();
    if (!deps.emailConfigured()) {
      // Deliverable 4: without an email provider nothing can be sent — the
      // skip is recorded for EVERY candidate and the path stays green
      // (deploy enablement is a human step; dev/E2E asserts the skip).
      for (const candidate of candidates) {
        report.entries.push({
          recipient: candidate.email,
          outcome: "skipped",
          reason: SKIP_REASONS.noProvider,
        });
      }
      return report;
    }
    const body = buildDigestBody(counts, tasks, date);
    const subject = buildDigestSubject(date);
    for (const candidate of candidates) {
      await deliverToCandidate(candidate, subject, body, deps, report);
    }
  } catch (error) {
    recordError(report, deps, error);
  }
  return report;
}

async function deliverToCandidate(
  candidate: DigestCandidate,
  subject: string,
  body: string,
  deps: DailyDigestDeps,
  report: GroundworkDigestReport,
): Promise<void> {
  try {
    if (candidate.role !== PROPERTY_MANAGER_ROLE) {
      // §7.10(c): the digest goes to the PM — staff are skipped with a
      // recorded reason even if their state ever carried the toggle.
      report.entries.push({
        recipient: candidate.email,
        outcome: "skipped",
        reason: SKIP_REASONS.notPropertyManager,
      });
      return;
    }
    if (!candidate.digestEnabled) {
      report.entries.push({
        recipient: candidate.email,
        outcome: "skipped",
        reason: SKIP_REASONS.digestOff,
      });
      return;
    }
    if (candidate.email.trim().length === 0) {
      report.entries.push({
        recipient: candidate.email,
        outcome: "skipped",
        reason: SKIP_REASONS.noEmail,
      });
      return;
    }
    const outcome = await deps.sender.send({
      to: candidate.email,
      subject,
      text: body,
    });
    if (outcome.ok) {
      report.entries.push({ recipient: candidate.email, outcome: "sent" });
      return;
    }
    recordError(report, deps, outcome.message ?? "Digest email send failed");
    report.entries.push({
      recipient: candidate.email,
      outcome: "skipped",
      reason: SKIP_REASONS.sendFailed,
    });
  } catch (error) {
    recordError(report, deps, error);
    report.entries.push({
      recipient: candidate.email,
      outcome: "skipped",
      reason: SKIP_REASONS.sendFailed,
    });
  }
}

/** Failures are logged, never thrown (deliverable 4's invariant). */
function recordError(
  report: GroundworkDigestReport,
  deps: DailyDigestDeps,
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error);
  report.errors.push(message);
  deps.log?.(message);
}
