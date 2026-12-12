// @vitest-environment jsdom
/**
 * F-076 rework (PM note b): the stub's fire-and-forget send-path discarded
 * the NotifyPushReport — only the recorded sends were exposed via
 * __GW_PUSH_SENDS__, so skips/prunes/errors were invisible to dev/E2E. The
 * report now lands in the __GW_PUSH_REPORTS__ hook (copy-out, the same
 * diagnostics-surface class as the sends hook). jsdom because the hook is
 * only set when `window` exists (stub.ts is imported under node too).
 */
import { describe, expect, it } from "vitest";
import type { GroundworkNewPushSubscription } from "./notification-types";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";

/** Map-backed storage (no persistence needed; the lifecycle-suite pattern). */
function fakeStorage(): StubStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** A subscription as the browser's PushManager.subscribe() would hand back
 * (the stub-notifications-suite fixture). */
function subscription(): GroundworkNewPushSubscription {
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    auth: "aBcDeFgHiJkLmNoPqRsTuV",
    userAgent: "Mozilla/5.0 (iPhone)",
  };
}

const GARDENER = "gardener@groundwork.test";
const LAWN = "lawn@groundwork.test";
const PM = "pm@groundwork.test";

/**
 * A PM-signed-in layer holding one subscription for GARDENER. The owner-only
 * seam stamps the signed-in user, so the gardener saves it first, then the
 * PM switches in on the SAME instance — one notifications-state bag (the
 * service-role RLS bypass, mirrored in memory) outlives the switch.
 */
async function pmLayerWithGardenerSubscription() {
  const layer = createStubData({ storage: fakeStorage() });
  const gardener = await layer.auth.signIn(GARDENER, STUB_FIXTURE_PASSWORD);
  if (!gardener.ok) throw new Error("fixture gardener sign-in failed");
  const saved = await layer.notifications.savePushSubscription(subscription());
  if (!saved.ok) {
    throw new Error("savePushSubscription refused a valid subscription");
  }
  const pm = await layer.auth.signIn(PM, STUB_FIXTURE_PASSWORD);
  if (!pm.ok) throw new Error("fixture PM sign-in failed");
  return layer;
}

/**
 * Deterministic flush of the fire-and-forget chain: assignTask resolves
 * before the async dispatcher's report lands in the buffer — one macrotask
 * lets the whole pending microtask chain (deliver → record) drain first.
 */
async function flushPush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function pushReports(): unknown[] {
  const hook = (window as unknown as Record<string, unknown>)[
    "__GW_PUSH_REPORTS__"
  ];
  if (typeof hook !== "function") {
    throw new Error("__GW_PUSH_REPORTS__ hook missing (window-less env?)");
  }
  return (hook as () => unknown[])();
}

describe("stub push report diagnostics (F-076 rework)", () => {
  it("an assignment to a subscribed gardener records its fire-and-forget report on the hook", async () => {
    const layer = await pmLayerWithGardenerSubscription();
    const created = await layer.tasks.createTask({
      description: "Trim the hedge by villa 4",
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const assigned = await layer.tasks.assignTask(created.task.id, GARDENER);
    if (!assigned.ok) throw new Error("assignTask refused a valid assignment");
    await flushPush();

    expect(pushReports()).toHaveLength(1);
    expect(pushReports()[0]).toEqual({
      kind: "assigned",
      taskId: created.task.id,
      recipients: [GARDENER],
      sent: 1,
      skipped: [],
      pruned: [],
      errors: [],
    });
    // The report mirrors the send the recording double recorded — the two
    // hooks tell one coherent story (same task, same recipient, one send).
    const sends = (
      (window as unknown as Record<string, unknown>)[
        "__GW_PUSH_SENDS__"
      ] as () => Array<{ recipient: string; payload: { taskId: string } }>
    )();
    expect(sends).toHaveLength(1);
    expect(sends[0].recipient).toBe(GARDENER);
    expect(sends[0].payload.taskId).toBe(created.task.id);
  });

  it("the hook hands out copies — mutating a report cannot corrupt the buffer", async () => {
    const layer = await pmLayerWithGardenerSubscription();
    const created = await layer.tasks.createTask({
      description: "Water the greenhouse",
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const assigned = await layer.tasks.assignTask(created.task.id, GARDENER);
    if (!assigned.ok) throw new Error("assignTask refused a valid assignment");
    await flushPush();

    const grabbed = pushReports()[0] as { sent: number; skipped: unknown[] };
    grabbed.sent = 999;
    grabbed.skipped.push({ recipient: "x", reason: "forged" });
    expect(pushReports()[0]).toMatchObject({ sent: 1, skipped: [] });
  });
});

/**
 * Re-test adversarial additions (gv-tester, 2026-12-12): the builder's two
 * tests pin the all-clean sent:1 report and one copy-out mutation. These pin
 * the OTHER report classes the hook exists to surface (PM note b named
 * "skips/prunes/errors" — the reachable-in-stub classes are the sent:0
 * no-subscription report, accumulation across assignments, and read
 * stability) — a diagnostics hook that only ever showed the happy report
 * would hide exactly the states it was built to expose.
 */
describe("stub push report diagnostics — re-test adversarial additions", () => {
  it("an assignment to a user with NO subscription records a sent:0 report — and the sends hook stays empty (no phantom send)", async () => {
    const layer = createStubData({ storage: fakeStorage() });
    const pm = await layer.auth.signIn(PM, STUB_FIXTURE_PASSWORD);
    if (!pm.ok) throw new Error("fixture PM sign-in failed");
    const created = await layer.tasks.createTask({
      description: "Sweep the potting shed",
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const assigned = await layer.tasks.assignTask(created.task.id, GARDENER);
    if (!assigned.ok) throw new Error("assignTask refused a valid assignment");
    await flushPush();

    expect(pushReports()).toHaveLength(1);
    expect(pushReports()[0]).toEqual({
      kind: "assigned",
      taskId: created.task.id,
      recipients: [GARDENER],
      sent: 0,
      skipped: [],
      pruned: [],
      errors: [],
    });
    const sends = (
      (window as unknown as Record<string, unknown>)[
        "__GW_PUSH_SENDS__"
      ] as () => unknown[]
    )();
    expect(sends).toHaveLength(0);
  });

  it("reports accumulate in assignment order across assignments (buffer appends, never replaces)", async () => {
    const layer = await pmLayerWithGardenerSubscription();
    const first = await layer.tasks.createTask({
      description: "Turn the compost",
    });
    const second = await layer.tasks.createTask({
      description: "Rake the orchard paths",
    });
    if (!first.ok || !second.ok) throw new Error("createTask refused a valid task");
    const assignedFirst = await layer.tasks.assignTask(first.task.id, GARDENER);
    const assignedSecond = await layer.tasks.assignTask(
      second.task.id,
      GARDENER,
    );
    if (!assignedFirst.ok || !assignedSecond.ok) {
      throw new Error("assignTask refused a valid assignment");
    }
    await flushPush();

    const reports = pushReports() as Array<{ taskId: string; sent: number }>;
    expect(reports).toHaveLength(2);
    expect(reports.map((report) => report.taskId)).toEqual([
      first.task.id,
      second.task.id,
    ]);
    expect(reports.every((report) => report.sent === 1)).toBe(true);
  });

  it("repeated hook reads are stable — reading twice neither duplicates nor grows the buffer", async () => {
    const layer = await pmLayerWithGardenerSubscription();
    const created = await layer.tasks.createTask({
      description: "Deadhead the roses",
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const assigned = await layer.tasks.assignTask(created.task.id, GARDENER);
    if (!assigned.ok) throw new Error("assignTask refused a valid assignment");
    await flushPush();

    const firstRead = pushReports();
    const secondRead = pushReports();
    expect(secondRead).toHaveLength(1);
    expect(secondRead).toEqual(firstRead);
    expect(pushReports()).toHaveLength(1);
  });

  it("mixed report classes share one buffer — a sent:1 and a sent:0 report both land with their own taskIds", async () => {
    const layer = await pmLayerWithGardenerSubscription();
    const subscribed = await layer.tasks.createTask({
      description: "Pot the seedlings",
    });
    if (!subscribed.ok) throw new Error("createTask refused a valid task");
    const assignedToSubscribed = await layer.tasks.assignTask(
      subscribed.task.id,
      GARDENER,
    );
    if (!assignedToSubscribed.ok) {
      throw new Error("assignTask refused a valid assignment");
    }
    const unsubscribed = await layer.tasks.createTask({
      description: "Lay mulch by the gate",
    });
    if (!unsubscribed.ok) throw new Error("createTask refused a valid task");
    const assignedToUnsubscribed = await layer.tasks.assignTask(
      unsubscribed.task.id,
      LAWN,
    );
    if (!assignedToUnsubscribed.ok) {
      throw new Error("assignTask refused a valid assignment");
    }
    await flushPush();

    const reports = pushReports() as Array<{
      taskId: string;
      recipients: string[];
      sent: number;
    }>;
    expect(reports).toHaveLength(2);
    const byTask = new Map(reports.map((report) => [report.taskId, report]));
    expect(byTask.get(subscribed.task.id)).toMatchObject({
      recipients: [GARDENER],
      sent: 1,
    });
    expect(byTask.get(unsubscribed.task.id)).toMatchObject({
      recipients: [LAWN],
      sent: 0,
    });
    // The two hooks tell one coherent story about the MIXED buffer too:
    // exactly one send total (the subscribed recipient's).
    const sends = (
      (window as unknown as Record<string, unknown>)[
        "__GW_PUSH_SENDS__"
      ] as () => Array<{ recipient: string }>
    )();
    expect(sends).toHaveLength(1);
    expect(sends[0].recipient).toBe(GARDENER);
  });
});
