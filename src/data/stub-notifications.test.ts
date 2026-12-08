import { beforeEach, describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import type { GroundworkConnectivity } from "./types";
import type { GroundworkNewPushSubscription } from "./notification-types";

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** Deterministic manual connectivity (notifications stay online-managed). */
function manualConnectivity(
  online: boolean,
): GroundworkConnectivity & { setOnline(online: boolean): void } {
  let state = online;
  return {
    get online() {
      return state;
    },
    setOnline(next: boolean) {
      state = next;
    },
    onChange: () => () => {},
  };
}

const PM = "pm@groundwork.test";
const GARDENER = "gardener@groundwork.test";
const LAWN = "lawn@groundwork.test";

/** A subscription as the browser's PushManager.subscribe() would hand back. */
function subscription(
  overrides: Partial<GroundworkNewPushSubscription> = {},
): GroundworkNewPushSubscription {
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    auth: "aBcDeFgHiJkLmNoPqRsTuV",
    userAgent: "Mozilla/5.0 (iPhone)",
    ...overrides,
  };
}

describe("stub notifications (F-074, spec AC 1/2/3/4)", () => {
  let storage: StubStorage;

  beforeEach(() => {
    storage = fakeStorage();
  });

  async function layerWith(online = true) {
    return createStubData({
      storage,
      now: () => "2026-12-09T09:00:00.000Z",
      connectivity: manualConnectivity(online),
    });
  }

  async function signInAs(
    layer: Awaited<ReturnType<typeof layerWith>>,
    email: string,
  ) {
    const signedIn = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedIn.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  it("getMy reports the all-false defaults when no row exists yet (§3)", async () => {
    const layer = await signInAs(await layerWith(), GARDENER);
    const result = await layer.notifications.getMyNotificationPreferences();
    expect(result).toEqual({
      ok: true,
      preferences: {
        userId: GARDENER,
        villageKey: "default",
        pushEnabled: false,
        teamQueuePush: false,
        digestEnabled: false,
        updatedAt: "2026-12-09T09:00:00.000Z",
      },
    });
  });

  it("updateMy creates the row on first save and read-back mirrors it (AC 2)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const updated = await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: true,
      teamQueuePush: true,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.preferences).toEqual({
      userId: PM,
      villageKey: "default",
      pushEnabled: true,
      teamQueuePush: true,
      digestEnabled: false,
      updatedAt: "2026-12-09T09:00:00.000Z",
    });
    const readBack = await layer.notifications.getMyNotificationPreferences();
    expect(readBack.ok).toBe(true);
    if (!readBack.ok) return;
    expect(readBack.preferences).toEqual(updated.preferences);
  });

  it("updateMy changes only the provided toggles (§7.10 per-user tuning)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: true,
      digestEnabled: true,
    });
    const second = await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: false,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.preferences).toMatchObject({
      pushEnabled: false,
      teamQueuePush: false,
      digestEnabled: true,
    });
  });

  it("invalid updates refuse with invalid-input and write nothing (AC 2)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const unknown = await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: true,
      quietHours: "22:00-07:00",
    } as never);
    expect(unknown).toEqual({
      ok: false,
      reason: "invalid-input",
      message: "quietHours is not a notification setting",
    });
    const empty = await layer.notifications.updateMyNotificationPreferences(
      {} as never,
    );
    expect(empty).toMatchObject({ ok: false, reason: "invalid-input" });
    const garbage = await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: "yes",
    } as never);
    expect(garbage).toMatchObject({ ok: false, reason: "invalid-input" });
    const readBack = await layer.notifications.getMyNotificationPreferences();
    if (!readBack.ok) throw new Error("read-back failed");
    expect(readBack.preferences.pushEnabled).toBe(false);
  });

  it("the PM saves a subscription: minted id, owner attribution, village key (AC 2)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const saved = await layer.notifications.savePushSubscription(subscription());
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.subscription).toMatchObject({
      villageKey: "default",
      userId: PM,
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      userAgent: "Mozilla/5.0 (iPhone)",
      createdAt: "2026-12-09T09:00:00.000Z",
    });
    expect(saved.subscription.id).toBeTruthy();
  });

  it("saving the same endpoint refreshes the keys instead of duplicating (§7.10 idempotence)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const first = await layer.notifications.savePushSubscription(
      subscription(),
    );
    const second = await layer.notifications.savePushSubscription(
      subscription({
        p256dh: "NEW-KEY-MATERIAL",
        auth: "NEW-AUTH-SECRET",
        userAgent: "Mozilla/5.0 (Android)",
      }),
    );
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.subscription.id).toBe(first.subscription.id);
    expect(second.subscription.p256dh).toBe("NEW-KEY-MATERIAL");
    expect(second.subscription.auth).toBe("NEW-AUTH-SECRET");
    const listed = await layer.notifications.listMyPushSubscriptions();
    if (!listed.ok) throw new Error("list failed");
    expect(listed.subscriptions).toHaveLength(1);
  });

  it("a re-registration without the device hint clears it (§7.7: stored metadata only)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    await layer.notifications.savePushSubscription(subscription());
    const second = await layer.notifications.savePushSubscription(
      subscription({ userAgent: undefined }),
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.subscription.userAgent).toBeUndefined();
  });

  it("lists only the caller's own subscriptions, oldest first (owner-only, AC 2)", async () => {
    const layer = await signInAs(await layerWith(), GARDENER);
    const first = await layer.notifications.savePushSubscription(
      subscription({ endpoint: "https://fcm.googleapis.com/fcm/send/1" }),
    );
    const second = await layer.notifications.savePushSubscription(
      subscription({ endpoint: "https://fcm.googleapis.com/fcm/send/2" }),
    );
    if (!first.ok || !second.ok) throw new Error("save failed");
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    const lawnList = await layer.notifications.listMyPushSubscriptions();
    expect(lawnList).toEqual({ ok: true, subscriptions: [] });
    await layer.auth.signOut();
    await signInAs(layer, GARDENER);
    const mine = await layer.notifications.listMyPushSubscriptions();
    if (!mine.ok) throw new Error("list failed");
    expect(mine.subscriptions.map((s) => s.endpoint)).toEqual([
      "https://fcm.googleapis.com/fcm/send/1",
      "https://fcm.googleapis.com/fcm/send/2",
    ]);
  });

  it("an endpoint registered to another account refuses as unavailable (the RLS-hidden row)", async () => {
    const layer = await signInAs(await layerWith(), GARDENER);
    const saved = await layer.notifications.savePushSubscription(
      subscription(),
    );
    if (!saved.ok) throw new Error("save failed");
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    const collision = await layer.notifications.savePushSubscription(
      subscription(),
    );
    expect(collision).toEqual({
      ok: false,
      reason: "unavailable",
      message:
        "Could not save the subscription: this device is already registered",
    });
    // The original registration is untouched.
    await layer.auth.signOut();
    await signInAs(layer, GARDENER);
    const listed = await layer.notifications.listMyPushSubscriptions();
    if (!listed.ok) throw new Error("list failed");
    expect(listed.subscriptions).toHaveLength(1);
  });

  it("unsubscribe deletes the caller's row; other owners' rows stay not-found (AC 2)", async () => {
    const layer = await signInAs(await layerWith(), GARDENER);
    const saved = await layer.notifications.savePushSubscription(
      subscription(),
    );
    if (!saved.ok) throw new Error("save failed");
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    const foreign = await layer.notifications.deletePushSubscription(
      saved.subscription.id,
    );
    expect(foreign).toEqual({
      ok: false,
      reason: "not-found",
      message: "No subscription found for this id",
    });
    await layer.auth.signOut();
    await signInAs(layer, GARDENER);
    const removed = await layer.notifications.deletePushSubscription(
      saved.subscription.id,
    );
    expect(removed).toEqual({ ok: true });
    const listed = await layer.notifications.listMyPushSubscriptions();
    if (!listed.ok) throw new Error("list failed");
    expect(listed.subscriptions).toHaveLength(0);
    const unknown = await layer.notifications.deletePushSubscription("sub-9999");
    expect(unknown).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("signed-out callers are refused unauthorized on every method (AC 2)", async () => {
    const layer = await layerWith();
    const methods = layer.notifications;
    expect(await methods.getMyNotificationPreferences()).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(await methods.updateMyNotificationPreferences({} as never)).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(await methods.savePushSubscription(subscription())).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(await methods.listMyPushSubscriptions()).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(await methods.deletePushSubscription("sub-0001")).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("every role manages its OWN rows — no role gate, ownership is the gate (§7.10; the F-066 G1 evidence, closed at the source)", async () => {
    // §7.10 tunes notifications per-user in settings, so the fail-closed
    // surface is AUTHENTICATION (the signed-out refusals above), not role:
    // both non-PM roles own their preference/subscription writes.
    for (const member of [GARDENER, LAWN]) {
      const layer = await signInAs(await layerWith(), member);
      const updated =
        await layer.notifications.updateMyNotificationPreferences({
          teamQueuePush: true,
        });
      expect(updated).toMatchObject({
        ok: true,
        preferences: { userId: member, teamQueuePush: true },
      });
      const saved = await layer.notifications.savePushSubscription(
        subscription(),
      );
      expect(saved).toMatchObject({
        ok: true,
        subscription: { userId: member },
      });
    }
  });

  it("notifications stay online-managed: every method refuses offline and NOTHING rides the outbox (AC 3)", async () => {
    const layer = await signInAs(await layerWith(false), PM);
    const methods = layer.notifications;
    expect(await methods.getMyNotificationPreferences()).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Notifications are unavailable offline",
    });
    expect(
      await methods.updateMyNotificationPreferences({ pushEnabled: true }),
    ).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Notifications are managed online; reconnect to change them",
    });
    expect(await methods.savePushSubscription(subscription())).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Notifications are managed online; reconnect to change them",
    });
    expect(await methods.listMyPushSubscriptions()).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Notifications are unavailable offline",
    });
    expect(await methods.deletePushSubscription("sub-0001")).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Notifications are managed online; reconnect to change them",
    });
    expect(await layer.offline.listRecords()).toHaveLength(0);
  });

  it("preference rows are per-user: one account's toggles never leak into another's, same layer (tester addition, 2026-12-09)", async () => {
    const layer = await signInAs(await layerWith(), GARDENER);
    await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: true,
    });
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    const lawnView = await layer.notifications.getMyNotificationPreferences();
    expect(lawnView).toMatchObject({
      ok: true,
      preferences: {
        userId: LAWN,
        pushEnabled: false,
        teamQueuePush: false,
        digestEnabled: false,
      },
    });
    await layer.notifications.updateMyNotificationPreferences({
      digestEnabled: true,
    });
    await layer.auth.signOut();
    await signInAs(layer, GARDENER);
    const gardenerView =
      await layer.notifications.getMyNotificationPreferences();
    expect(gardenerView).toMatchObject({
      ok: true,
      preferences: { userId: GARDENER, pushEnabled: true, digestEnabled: false },
    });
  });

  it("returned records are copies: mutating a result never reaches the store (tester addition, 2026-12-09)", async () => {
    const layer = await signInAs(await layerWith(), PM);
    const saved = await layer.notifications.savePushSubscription(subscription());
    if (!saved.ok) throw new Error("save failed");
    saved.subscription.p256dh = "TAMPERED";
    saved.subscription.endpoint = "https://evil.example/tampered";
    const updated = await layer.notifications.updateMyNotificationPreferences({
      pushEnabled: true,
    });
    if (!updated.ok) throw new Error("update failed");
    updated.preferences.pushEnabled = false;
    const listed = await layer.notifications.listMyPushSubscriptions();
    if (!listed.ok) throw new Error("list failed");
    expect(listed.subscriptions[0]?.p256dh).toBe(
      "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    );
    expect(listed.subscriptions[0]?.endpoint).toBe(
      "https://fcm.googleapis.com/fcm/send/abc123",
    );
    const readBack = await layer.notifications.getMyNotificationPreferences();
    if (!readBack.ok) throw new Error("read-back failed");
    expect(readBack.preferences.pushEnabled).toBe(true);
  });
});
