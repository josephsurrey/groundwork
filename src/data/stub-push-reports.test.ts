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
