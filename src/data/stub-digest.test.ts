// @vitest-environment jsdom
/**
 * F-077 stub-side digest tests (deliverables 2–5 wiring): the PM-only
 * "send test digest" runs the SAME core the scheduled function runs —
 * counts from the in-memory task read (done-but-overdue excluded
 * end-to-end), the caller's stored preference (absent row = the §3 false
 * default), the RECORDING email double (nothing leaves the machine), and
 * the `__GW_DIGEST_SENDS__` diagnostics hook (copy-out, the F-076 sends-hook
 * rule). jsdom because the hook is only set when `window` exists (stub.ts
 * is imported under node too) — the stub-push-reports.test.ts class.
 */
import { describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import { createManualConnectivity } from "./offline";
import type { GroundworkConnectivity } from "./types";

const PM = "pm@groundwork.test";
const GARDENER = "gardener@groundwork.test";
/** The stub's injected clock: the digest date and task due dates pin off it. */
const TODAY = "2026-12-12";

function fakeStorage(): StubStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

async function signIn(layer: ReturnType<typeof createStubData>, email: string) {
  const result = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
  if (!result.ok) throw new Error(`fixture sign-in failed for ${email}`);
}

function digestSends(): Array<{ message: { to: string; subject: string; text: string } }> {
  const hook = (window as unknown as Record<string, unknown>)[
    "__GW_DIGEST_SENDS__"
  ];
  if (typeof hook !== "function") {
    throw new Error("__GW_DIGEST_SENDS__ hook missing (window-less env?)");
  }
  return (hook as () => Array<{ message: { to: string; subject: string; text: string } }>)();
}

/** A layer signed in as the PM with a deterministic clock and three tasks:
 * one overdue, one due today (boundary), one done-but-overdue (excluded). */
async function pmLayer(options: {
  connectivity?: GroundworkConnectivity;
} = {}) {
  const layer = createStubData({
    storage: fakeStorage(),
    now: () => `${TODAY}T09:00:00.000Z`,
    ...(options.connectivity === undefined
      ? {}
      : { connectivity: options.connectivity }),
  });
  await signIn(layer, PM);
  const overdue = await layer.tasks.createTask({
    description: "Prune the overgrown hedge",
    resident: { requesterName: "Doris Higgins" },
    scheduledFor: "2026-12-10",
  });
  const dueToday = await layer.tasks.createTask({
    description: "Water the greenhouse beds",
    scheduledFor: TODAY,
  });
  if (!overdue.ok || !dueToday.ok) {
    throw new Error("createTask refused a valid fixture task");
  }
  const done = await layer.tasks.createTask({
    description: "Sweep the potting shed",
    scheduledFor: "2026-12-01",
  });
  if (!done.ok) throw new Error("createTask refused a valid fixture task");
  await layer.tasks.claimTask(done.task.id);
  const completed = await layer.tasks.completeTask(done.task.id, {});
  if (!completed.ok) throw new Error("completeTask refused a valid completion");
  return { layer, overdue, dueToday, done };
}

describe("stub sendTestDigest (F-077)", () => {
  it("an enabled PM gets an honest report — the two counts with done-but-overdue excluded — and the send lands on the recording double's hook", async () => {
    const { layer } = await pmLayer();
    const enabled = await layer.notifications.updateMyNotificationPreferences({
      digestEnabled: true,
    });
    if (!enabled.ok) throw new Error("the digest toggle write was refused");

    const result = await layer.notifications.sendTestDigest();
    if (!result.ok) throw new Error(`sendTestDigest refused: ${result.message}`);
    expect(result.report).toEqual({
      date: TODAY,
      openCount: 2,
      overdueCount: 1,
      entries: [{ recipient: PM, outcome: "sent" }],
      errors: [],
    });

    const sends = digestSends();
    expect(sends).toHaveLength(1);
    expect(sends[0].message.to).toBe(PM);
    expect(sends[0].message.subject).toBe(`Groundwork daily digest ${TODAY}`);
    expect(sends[0].message.text).toContain("Open tasks: 2");
    expect(sends[0].message.text).toContain("Overdue tasks: 1");
    expect(sends[0].message.text).toContain(
      "Prune the overgrown hedge (due 2026-12-10)",
    );
    // §7.7: the resident requester's name is never in the email.
    expect(sends[0].message.text).not.toContain("Doris");
    expect(sends[0].message.text).not.toContain("Higgins");
  });

  it("the hook hands out copies — mutating a returned send cannot corrupt the buffer", async () => {
    const { layer } = await pmLayer();
    const enabled = await layer.notifications.updateMyNotificationPreferences({
      digestEnabled: true,
    });
    if (!enabled.ok) throw new Error("the digest toggle write was refused");
    const result = await layer.notifications.sendTestDigest();
    if (!result.ok) throw new Error(`sendTestDigest refused: ${result.message}`);

    const grabbed = digestSends();
    grabbed[0].message.to = "tampered@groundwork.test";
    grabbed[0].message.text = "tampered";
    grabbed.pop();
    expect(digestSends()).toHaveLength(1);
    expect(digestSends()[0].message.to).toBe(PM);
  });

  it("the §3 default (no stored preference row) is digest OFF: the PM's run records skipped digest-off and no send", async () => {
    const { layer } = await pmLayer();
    const result = await layer.notifications.sendTestDigest();
    if (!result.ok) throw new Error(`sendTestDigest refused: ${result.message}`);
    expect(result.report.entries).toEqual([
      { recipient: PM, outcome: "skipped", reason: "digest-off" },
    ]);
    expect(digestSends()).toHaveLength(0);
  });

  it("staff are refused up front with unauthorized — the action never runs for a non-PM", async () => {
    const { layer } = await pmLayer();
    await signIn(layer, GARDENER);
    const result = await layer.notifications.sendTestDigest();
    expect(result).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can send a test digest",
    });
    expect(digestSends()).toHaveLength(0);
  });

  it("offline is refused with the notifications surface's deterministic unavailable message", async () => {
    const connectivity = createManualConnectivity(true);
    const { layer } = await pmLayer({ connectivity });
    const enabled = await layer.notifications.updateMyNotificationPreferences({
      digestEnabled: true,
    });
    if (!enabled.ok) throw new Error("the digest toggle write was refused");
    connectivity.setOnline(false);
    const result = await layer.notifications.sendTestDigest();
    expect(result).toEqual({
      ok: false,
      reason: "unavailable",
      message:
        "Notifications are managed online; reconnect to send a test digest",
    });
  });

  it("signed out is refused with unauthorized before anything else", async () => {
    const { layer } = await pmLayer();
    await layer.auth.signOut();
    const result = await layer.notifications.sendTestDigest();
    expect(result).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to send a test digest",
    });
    expect(digestSends()).toHaveLength(0);
  });
});
