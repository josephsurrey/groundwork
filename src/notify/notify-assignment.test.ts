import { describe, expect, it, vi } from "vitest";
import {
  buildPushPayload,
  createRecordingPushSender,
  sendNotificationEvent,
  type GroundworkPushPayload,
  type NotifyPushDeps,
  type NotifyPushEvent,
  type PushSendOutcome,
} from "./notify-assignment";
import type { GroundworkPushSubscription } from "../data/notification-types";

// F-076 send-path tests (AC 3, deliverables 3 + 4): the dispatcher's policy
// runs against in-memory deps and a recording/scripted sender double — no
// push service, no Deno runtime. "Read-back" assertions go through the SAME
// in-memory list the deps serve, mirroring how the deployed path would
// re-read after a prune.

const GARDENER = "gardener@groundwork.test";
const LAWN = "lawn@groundwork.test";
const TASK_ID = "task-0001";

function makeSubscription(
  id: string,
  userId: string,
): GroundworkPushSubscription {
  return {
    id,
    userId,
    villageKey: "village-1",
    endpoint: `https://push.example.test/send/${id}`,
    p256dh: `key-${id}`,
    auth: `auth-${id}`,
    createdAt: "2026-12-11T00:00:00.000Z",
  };
}

/** Scripted sender: the outcome each send call returns, in order. */
function makeScriptedSender(outcomes: Array<PushSendOutcome | "throw">) {
  const sends: Array<{ subscription: GroundworkPushSubscription }> = [];
  let index = 0;
  return {
    sends,
    async send(
      subscription: GroundworkPushSubscription,
    ): Promise<PushSendOutcome> {
      sends.push({ subscription });
      const outcome = outcomes[index];
      index += 1;
      if (outcome === "throw") throw new Error("network down");
      return outcome ?? { ok: true };
    },
  };
}

interface Fixture {
  deps: NotifyPushDeps;
  /** The subscriptions store, for read-back assertions. */
  store: GroundworkPushSubscription[];
  sender: ReturnType<typeof makeScriptedSender>;
  log: ReturnType<typeof vi.fn>;
}

function makeDeps(options: {
  subscriptions?: GroundworkPushSubscription[];
  teamQueuePush?: boolean;
  vapid?: boolean;
  senderOutcomes?: Array<PushSendOutcome | "throw">;
} = {}): Fixture {
  const store = [...(options.subscriptions ?? [])];
  const sender = makeScriptedSender(options.senderOutcomes ?? [{ ok: true }]);
  const log = vi.fn();
  return {
    store,
    sender,
    log,
    deps: {
      vapidConfigured: () => options.vapid ?? true,
      getPreferences: async () =>
        options.teamQueuePush === undefined
          ? null
          : { teamQueuePush: options.teamQueuePush },
      listSubscriptions: async (userId) =>
        store.filter((s) => s.userId === userId).map((s) => ({ ...s })),
      deleteSubscription: async (subscriptionId) => {
        const index = store.findIndex((s) => s.id === subscriptionId);
        if (index !== -1) store.splice(index, 1);
      },
      sender: sender as unknown as NotifyPushDeps["sender"],
      log,
    },
  };
}

const assignment: NotifyPushEvent = {
  kind: "assigned",
  taskId: TASK_ID,
  taskDescription: "Trim the hedge by the bowling green",
  recipients: [GARDENER],
};

describe("buildPushPayload (F-076 deliverable 1's JSON contract)", () => {
  it("an assignment maps to the assigned title, the description body, and the task detail route", () => {
    expect(buildPushPayload(assignment)).toEqual({
      title: "Task assigned to you",
      body: assignment.taskDescription,
      taskId: TASK_ID,
      route: `#/task/${TASK_ID}`,
    });
  });

  it("a team-queue event maps to the team-queue title", () => {
    expect(
      buildPushPayload({ ...assignment, kind: "team-queue-new-task" }).title,
    ).toBe("New task in your team's queue");
  });
});

describe("sendNotificationEvent: assignment (AC 3)", () => {
  it("sends to every subscription of the assignee — and only theirs", async () => {
    const fixture = makeDeps({
      subscriptions: [
        makeSubscription("sub-1", GARDENER),
        makeSubscription("sub-2", GARDENER),
        makeSubscription("sub-3", LAWN),
      ],
    });
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.sent).toBe(2);
    expect(report.pruned).toEqual([]);
    expect(report.errors).toEqual([]);
    expect(report.skipped).toEqual([]);
    expect(fixture.sender.sends.map((s) => s.subscription.id)).toEqual([
      "sub-1",
      "sub-2",
    ]);
    const payload = fixture.sender.sends[0].subscription;
    expect(payload.userId).toBe(GARDENER);
  });

  it("the recorded payload carries the title/body/taskId/route the SW renders", async () => {
    const recording = createRecordingPushSender();
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-1", GARDENER)],
    });
    fixture.deps.sender = recording;
    await sendNotificationEvent(assignment, fixture.deps);
    const sends = recording.sends();
    expect(sends).toHaveLength(1);
    expect(sends[0].recipient).toBe(GARDENER);
    expect(sends[0].subscriptionId).toBe("sub-1");
    expect(sends[0].endpoint).toContain("push.example.test");
    expect(sends[0].payload).toEqual<GroundworkPushPayload>({
      title: "Task assigned to you",
      body: assignment.taskDescription,
      taskId: TASK_ID,
      route: `#/task/${TASK_ID}`,
    });
  });

  it("assignment sends are NOT gated on the recipient's toggles (spec deliverable 3 gates only the team-queue kind)", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-1", GARDENER)],
      teamQueuePush: false,
    });
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.sent).toBe(1);
    expect(report.skipped).toEqual([]);
  });
});

describe("sendNotificationEvent: team queue (AC 3, both fixtures in one event)", () => {
  const teamQueue: NotifyPushEvent = {
    kind: "team-queue-new-task",
    taskId: TASK_ID,
    taskDescription: "New hedge task in the queue",
    recipients: [GARDENER, LAWN],
  };

  it("sends only to recipients whose team_queue_push is true", async () => {
    const fixture = makeDeps({
      subscriptions: [
        makeSubscription("sub-g", GARDENER),
        makeSubscription("sub-l", LAWN),
      ],
    });
    const perUser = new Map([
      [GARDENER, { teamQueuePush: true }],
      [LAWN, { teamQueuePush: false }],
    ]);
    fixture.deps.getPreferences = async (userId) => perUser.get(userId) ?? null;
    const report = await sendNotificationEvent(teamQueue, fixture.deps);
    expect(report.sent).toBe(1);
    expect(fixture.sender.sends.map((s) => s.subscription.id)).toEqual([
      "sub-g",
    ]);
    expect(report.skipped).toEqual([
      { recipient: LAWN, reason: "team-queue-push-off" },
    ]);
  });

  it("a recipient with no preferences row counts as OFF (the §3 default)", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-g", GARDENER)],
    });
    const report = await sendNotificationEvent(teamQueue, fixture.deps);
    expect(report.sent).toBe(0);
    expect(report.skipped).toEqual([
      { recipient: GARDENER, reason: "team-queue-push-off" },
      { recipient: LAWN, reason: "team-queue-push-off" },
    ]);
  });
});

describe("sendNotificationEvent: pruning 404/410 (AC 3, read-back)", () => {
  it.each([404, 410])(
    "a %d from the push service prunes the subscription (read-back: the list no longer returns it)",
    async (status) => {
      const fixture = makeDeps({
        subscriptions: [
          makeSubscription("sub-gone", GARDENER),
          makeSubscription("sub-live", GARDENER),
        ],
        senderOutcomes: [{ ok: false, statusCode: status, message: "gone" }],
      });
      const report = await sendNotificationEvent(assignment, fixture.deps);
      expect(report.pruned).toEqual(["sub-gone"]);
      // Read-back through the same list the deps serve.
      const remaining = await fixture.deps.listSubscriptions(GARDENER);
      expect(remaining.map((s) => s.id)).toEqual(["sub-live"]);
      expect(report.errors).toEqual([]);
    },
  );

  it("another failure status is logged and NOT pruned", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-1", GARDENER)],
      senderOutcomes: [{ ok: false, statusCode: 500, message: "boom" }],
    });
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.pruned).toEqual([]);
    expect(report.sent).toBe(0);
    expect(report.errors).toEqual(["boom"]);
    expect(fixture.log).toHaveBeenCalledWith("boom");
    expect(await fixture.deps.listSubscriptions(GARDENER)).toHaveLength(1);
  });
});

describe("sendNotificationEvent: failure isolation (never thrown, §3 line 82)", () => {
  it("a throwing sender is caught and logged", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-1", GARDENER)],
      senderOutcomes: ["throw"],
    });
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.sent).toBe(0);
    expect(report.errors).toEqual(["network down"]);
    expect(fixture.log).toHaveBeenCalledWith("network down");
  });

  it("a preferences read failure is caught and logged, later recipients still tried", async () => {
    const teamQueue: NotifyPushEvent = {
      kind: "team-queue-new-task",
      taskId: TASK_ID,
      taskDescription: "x",
      recipients: [GARDENER, LAWN],
    };
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-l", LAWN)],
    });
    const log = vi.fn();
    fixture.deps.getPreferences = async (userId) => {
      if (userId === GARDENER) throw new Error("prefs read failed");
      return { teamQueuePush: true };
    };
    fixture.deps.log = log;
    const report = await sendNotificationEvent(teamQueue, fixture.deps);
    expect(report.sent).toBe(1);
    expect(report.errors).toEqual(["prefs read failed"]);
  });

  it("a subscriptions read failure is caught and logged, no throw", async () => {
    const fixture = makeDeps({});
    fixture.deps.listSubscriptions = async () => {
      throw new Error("subs read failed");
    };
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.sent).toBe(0);
    expect(report.errors).toEqual(["subs read failed"]);
  });
});

describe("sendNotificationEvent: no VAPID configured (AC 3's recorded skip)", () => {
  it("every recipient is skipped with push-not-configured; the sender and the seam are never touched", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-1", GARDENER)],
      vapid: false,
    });
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.sent).toBe(0);
    expect(report.skipped).toEqual([
      { recipient: GARDENER, reason: "push-not-configured" },
    ]);
    expect(fixture.sender.sends).toHaveLength(0);
    expect(fixture.log).not.toHaveBeenCalled();
  });
});

// Tester adversarial additions (gv-tester, F-076): failure-isolation corners
// the builder's suite did not pin — a sender that throws SYNCHRONOUSLY (not
// a rejected promise), a prune whose delete itself fails, and cross-recipient
// isolation when one recipient's subscription is gone.
describe("tester additions: send-path failure corners (F-076)", () => {
  it("a sender that throws SYNCHRONOUSLY (not a rejected promise) is caught - no throw escapes the dispatcher", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-1", GARDENER)],
    });
    // A plain (non-async) function that throws: the await must still route
    // the throw into the report, not out of sendNotificationEvent.
    fixture.deps.sender = {
      send: () => {
        throw new Error("sync boom");
      },
    };
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.sent).toBe(0);
    expect(report.errors).toEqual(["sync boom"]);
    expect(fixture.log).toHaveBeenCalledWith("sync boom");
    // Not pruned: a sync throw carries no HTTP status.
    expect(report.pruned).toEqual([]);
    expect(await fixture.deps.listSubscriptions(GARDENER)).toHaveLength(1);
  });

  it("a prune whose deleteSubscription rejects is recorded as an error - no throw, no phantom prune, the row stays", async () => {
    const fixture = makeDeps({
      subscriptions: [makeSubscription("sub-stuck", GARDENER)],
      senderOutcomes: [{ ok: false, statusCode: 410, message: "gone" }],
    });
    fixture.deps.deleteSubscription = async () => {
      throw new Error("delete failed");
    };
    const report = await sendNotificationEvent(assignment, fixture.deps);
    expect(report.pruned).toEqual([]); // the prune did NOT complete
    expect(report.errors).toEqual(["delete failed"]);
    expect(fixture.log).toHaveBeenCalledWith("delete failed");
    expect(await fixture.deps.listSubscriptions(GARDENER)).toHaveLength(1);
  });

  it("one recipient's 404 prune does not stop the next recipient's send (cross-recipient isolation)", async () => {
    const fixture = makeDeps({
      subscriptions: [
        makeSubscription("sub-gone", GARDENER),
        makeSubscription("sub-lawn", LAWN),
      ],
      senderOutcomes: [{ ok: false, statusCode: 404, message: "gone" }],
    });
    const event: NotifyPushEvent = {
      ...assignment,
      recipients: [GARDENER, LAWN],
    };
    const report = await sendNotificationEvent(event, fixture.deps);
    expect(report.pruned).toEqual(["sub-gone"]);
    expect(report.sent).toBe(1);
    expect(report.errors).toEqual([]);
    expect(await fixture.deps.listSubscriptions(GARDENER)).toHaveLength(0);
    expect(await fixture.deps.listSubscriptions(LAWN)).toHaveLength(1);
  });
});
