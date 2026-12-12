/**
 * F-076 send-path core (§7.10(b) lines 166–170): the environment-neutral
 * notification dispatcher behind the notify-assignment edge function. A
 * browser cannot push — the deployed Deno wrapper
 * (supabase/functions/notify-assignment/index.ts) builds the deps from the
 * service-role client and the web-push library, while the stub data layer
 * (src/data/stub.ts) builds them from the in-memory notification state and a
 * RECORDING sender double: dev/E2E never sends real push (spec deliverable
 * 4). The dispatcher is best-effort by design (§3 line 82): every failure is
 * reported and logged, never thrown into the assignment path.
 */
import { taskDetailHash } from "../routes";
import type { GroundworkPushSubscription } from "../data/notification-types";

/** The JSON payload the SW push handler parses (sw-core.ts, deliverable 1). */
export interface GroundworkPushPayload {
  title: string;
  body: string;
  taskId: string;
  route: string;
}

/**
 * The one send event the path handles (deliverable 3): a task assignment to
 * a person, or a new task landing in a team's queue. The caller resolves
 * the recipient set (the deploy-side webhook resolves team membership; the
 * stub wires the assignee) — the dispatcher tunes per recipient.
 */
export interface NotifyPushEvent {
  kind: "assigned" | "team-queue-new-task";
  taskId: string;
  taskDescription: string;
  recipients: string[];
}

/** One push service call's outcome (the double records; web-push throws). */
export interface PushSendOutcome {
  ok: boolean;
  /** The push service's HTTP status on failure — 404/410 mean "gone". */
  statusCode?: number;
  message?: string;
}

/**
 * The injectable sender at the stub/edge-function boundary (deliverable 4):
 * the edge function wires the real web-push library; dev/E2E injects the
 * recording double so sends are assertable without a push service.
 */
export interface PushSender {
  send(
    subscription: GroundworkPushSubscription,
    payload: GroundworkPushPayload,
  ): Promise<PushSendOutcome>;
}

export interface RecordedPushSend {
  at: string;
  /** The subscription owner's identity key (who was notified). */
  recipient: string;
  subscriptionId: string;
  endpoint: string;
  payload: GroundworkPushPayload;
}

export interface RecordingPushSender extends PushSender {
  /** Copies of every recorded send, in order (callers never hold the list). */
  sends(): RecordedPushSend[];
  reset(): void;
}

/** The dev/E2E double: records sends, always succeeds, never contacts a
 * push service. Exposed to the harness through the stub's diagnostics hook. */
export function createRecordingPushSender(
  now: () => string = () => new Date().toISOString(),
): RecordingPushSender {
  const recorded: RecordedPushSend[] = [];
  return {
    async send(
      subscription: GroundworkPushSubscription,
      payload: GroundworkPushPayload,
    ): Promise<PushSendOutcome> {
      recorded.push({
        at: now(),
        recipient: subscription.userId,
        subscriptionId: subscription.id,
        endpoint: subscription.endpoint,
        payload: { ...payload },
      });
      return { ok: true };
    },
    sends(): RecordedPushSend[] {
      return recorded.map((send) => ({ ...send, payload: { ...send.payload } }));
    },
    reset(): void {
      recorded.length = 0;
    },
  };
}

export interface NotifyPushDeps {
  /** Whether VAPID credentials are configured (deliverable 3: absent env →
   * recorded skip, never a throw). */
  vapidConfigured(): boolean;
  /** The recipient's stored preferences row, or null when none exists. */
  getPreferences(userId: string): Promise<{ teamQueuePush: boolean } | null>;
  /** The recipient's subscriptions (service role on the deployed path). */
  listSubscriptions(userId: string): Promise<GroundworkPushSubscription[]>;
  /** Prunes one subscription (deliverable 3: 404/410 endpoints). */
  deleteSubscription(subscriptionId: string): Promise<unknown>;
  sender: PushSender;
  /** Where failures land (deploy-side observability); default silent. */
  log?(message: string): void;
}

export interface NotifyPushReport {
  kind: NotifyPushEvent["kind"];
  taskId: string;
  recipients: string[];
  sent: number;
  skipped: Array<{ recipient: string; reason: string }>;
  /** Subscription ids pruned after a 404/410 from the push service. */
  pruned: string[];
  /** Logged failures that were not prunes (never thrown). */
  errors: string[];
}

/** Builds the payload the SW renders (deliverable 1's JSON contract). */
export function buildPushPayload(event: NotifyPushEvent): GroundworkPushPayload {
  return {
    title:
      event.kind === "assigned"
        ? "Task assigned to you"
        : "New task in your team's queue",
    body: event.taskDescription,
    taskId: event.taskId,
    route: taskDetailHash(event.taskId),
  };
}

/**
 * Dispatches one event to its recipients' subscriptions. Best-effort by
 * design: the report carries everything (sends, skips, prunes, logged
 * errors) and this function never throws — the assignment path's invariant
 * (§3 line 82).
 */
export async function sendNotificationEvent(
  event: NotifyPushEvent,
  deps: NotifyPushDeps,
): Promise<NotifyPushReport> {
  const report: NotifyPushReport = {
    kind: event.kind,
    taskId: event.taskId,
    recipients: [...event.recipients],
    sent: 0,
    skipped: [],
    pruned: [],
    errors: [],
  };
  try {
    if (!deps.vapidConfigured()) {
      // Deliverable 3: without VAPID credentials nothing can be sent — the
      // skip is recorded and the path stays green (deploy enablement is a
      // human step; dev/E2E asserts the skip).
      for (const recipient of event.recipients) {
        report.skipped.push({ recipient, reason: "push-not-configured" });
      }
      return report;
    }
    const payload = buildPushPayload(event);
    for (const recipient of event.recipients) {
      await deliverToRecipient(event, recipient, payload, deps, report);
    }
  } catch (error) {
    recordError(report, deps, error);
  }
  return report;
}

async function deliverToRecipient(
  event: NotifyPushEvent,
  recipient: string,
  payload: GroundworkPushPayload,
  deps: NotifyPushDeps,
  report: NotifyPushReport,
): Promise<void> {
  try {
    if (event.kind === "team-queue-new-task") {
      const preferences = await deps.getPreferences(recipient);
      if (preferences?.teamQueuePush !== true) {
        // §7.10(b): team-queue pushes only with the user's team_queue_push on.
        report.skipped.push({ recipient, reason: "team-queue-push-off" });
        return;
      }
    }
    const subscriptions = await deps.listSubscriptions(recipient);
    for (const subscription of subscriptions) {
      await deliverToSubscription(subscription, payload, deps, report);
    }
  } catch (error) {
    recordError(report, deps, error);
  }
}

async function deliverToSubscription(
  subscription: GroundworkPushSubscription,
  payload: GroundworkPushPayload,
  deps: NotifyPushDeps,
  report: NotifyPushReport,
): Promise<void> {
  try {
    const outcome = await deps.sender.send(subscription, payload);
    if (outcome.ok) {
      report.sent += 1;
      return;
    }
    if (outcome.statusCode === 404 || outcome.statusCode === 410) {
      // Deliverable 3: the push service says this endpoint is gone — prune
      // the stale subscription (read-back pinned by the tests).
      await deps.deleteSubscription(subscription.id);
      report.pruned.push(subscription.id);
      return;
    }
    recordError(report, deps, outcome.message ?? "Push send failed");
  } catch (error) {
    recordError(report, deps, error);
  }
}

/** Failures are logged, never thrown (deliverable 3's invariant). */
function recordError(
  report: NotifyPushReport,
  deps: NotifyPushDeps,
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error);
  report.errors.push(message);
  deps.log?.(message);
}
