import { describe, expect, it } from "vitest";
import {
  PUSH_ENDPOINT_MAX_LENGTH,
  PUSH_KEY_MAX_LENGTH,
  USER_AGENT_MAX_LENGTH,
  validateNewPushSubscription,
  validateNotificationPreferencesUpdate,
} from "./notification-validation";

// F-074 (deliverable 3): the notification seam's validation contract.
// All assertions are on pure functions (text-only working agreement).

describe("validateNotificationPreferencesUpdate (F-074)", () => {
  it("accepts the three toggles and passes booleans through", () => {
    const result = validateNotificationPreferencesUpdate({
      pushEnabled: true,
      teamQueuePush: false,
      digestEnabled: true,
    });
    expect(result).toEqual({
      ok: true,
      value: { pushEnabled: true, teamQueuePush: false, digestEnabled: true },
    });
  });

  it("accepts a partial update (at least one toggle)", () => {
    const result = validateNotificationPreferencesUpdate({
      digestEnabled: true,
    });
    expect(result).toEqual({ ok: true, value: { digestEnabled: true } });
  });

  it("coerces the sanctioned truthy/falsy spellings (deliverable 3)", () => {
    for (const [raw, value] of [
      ["true", true],
      ["false", false],
      [1, true],
      [0, false],
    ] as const) {
      const result = validateNotificationPreferencesUpdate({
        pushEnabled: raw,
      });
      expect(result).toEqual({ ok: true, value: { pushEnabled: value } });
    }
  });

  it("refuses a non-boolean, non-coercible toggle instead of guessing", () => {
    const result = validateNotificationPreferencesUpdate({
      pushEnabled: "yes",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toBe("Choose on or off for push");
  });

  it("refuses unknown fields (deliverable 3)", () => {
    const result = validateNotificationPreferencesUpdate({
      pushEnabled: true,
      quietHours: "22:00-07:00",
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected refusal");
    expect(result.message).toBe("quietHours is not a notification setting");
  });

  it("refuses an empty update and a non-object input", () => {
    expect(validateNotificationPreferencesUpdate({})).toEqual({
      ok: false,
      message: "Nothing to change",
    });
    expect(validateNotificationPreferencesUpdate(null)).toEqual({
      ok: false,
      message: "Nothing to change",
    });
    expect(validateNotificationPreferencesUpdate("push")).toEqual({
      ok: false,
      message: "Nothing to change",
    });
  });
});

describe("validateNewPushSubscription (F-074)", () => {
  const VALID = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    auth: "aBcDeFgHiJkLmNoPqRsTuV",
    userAgent: "Mozilla/5.0 (iPhone)",
  };

  it("accepts a valid https subscription, trimming the fields", () => {
    const result = validateNewPushSubscription({
      ...VALID,
      endpoint: `  ${VALID.endpoint} `,
      userAgent: "  Mozilla/5.0 (iPhone)  ",
    });
    expect(result).toEqual({ ok: true, value: VALID });
  });

  it("accepts a subscription without the optional device hint", () => {
    const minimal = {
      endpoint: VALID.endpoint,
      p256dh: VALID.p256dh,
      auth: VALID.auth,
    };
    expect(validateNewPushSubscription(minimal)).toEqual({
      ok: true,
      value: minimal,
    });
  });

  it("requires the endpoint to be a push-service URL shape (https)", () => {
    const missing = validateNewPushSubscription({
      ...VALID,
      endpoint: "   ",
    });
    expect(missing).toEqual({
      ok: false,
      message: "The subscription endpoint is missing",
    });
    const notUrl = validateNewPushSubscription({
      ...VALID,
      endpoint: "not a url",
    });
    expect(notUrl).toEqual({
      ok: false,
      message: "The subscription endpoint is not a URL",
    });
    const insecure = validateNewPushSubscription({
      ...VALID,
      endpoint: "http://fcm.googleapis.com/fcm/send/abc123",
    });
    expect(insecure).toEqual({
      ok: false,
      message: "The subscription endpoint must be a secure (https) URL",
    });
    const tooLong = validateNewPushSubscription({
      ...VALID,
      endpoint: `https://fcm.googleapis.com/${"a".repeat(PUSH_ENDPOINT_MAX_LENGTH)}`,
    });
    expect(tooLong).toEqual({
      ok: false,
      message: "The subscription endpoint is not valid",
    });
  });

  it("requires non-empty p256dh/auth key material", () => {
    const noKey = validateNewPushSubscription({ ...VALID, p256dh: "" });
    expect(noKey).toEqual({
      ok: false,
      message: "The subscription key is missing",
    });
    const noAuth = validateNewPushSubscription({ ...VALID, auth: 42 as never });
    expect(noAuth).toEqual({
      ok: false,
      message: "The subscription auth secret is missing",
    });
    const garbageKey = validateNewPushSubscription({
      ...VALID,
      p256dh: "x".repeat(PUSH_KEY_MAX_LENGTH + 1),
    });
    expect(garbageKey).toEqual({
      ok: false,
      message: "The subscription key is not valid",
    });
  });

  it("bounds the device hint (advisory metadata, §7.7)", () => {
    const tooLong = validateNewPushSubscription({
      ...VALID,
      userAgent: "M".repeat(USER_AGENT_MAX_LENGTH + 1),
    });
    expect(tooLong).toEqual({
      ok: false,
      message: "The device hint is not valid",
    });
    const empty = validateNewPushSubscription({ ...VALID, userAgent: "  " });
    expect(empty).toEqual({
      ok: false,
      message: "The device hint is not valid",
    });
  });

  it("refuses unknown fields and non-object inputs (deliverable 3)", () => {
    const unknown = validateNewPushSubscription({
      ...VALID,
      deviceFingerprint: "abc",
    });
    expect(unknown).toEqual({
      ok: false,
      message: "deviceFingerprint is not part of a subscription",
    });
    expect(validateNewPushSubscription(null)).toEqual({
      ok: false,
      message: "The subscription details are missing",
    });
    expect(validateNewPushSubscription("https://fcm.googleapis.com")).toEqual({
      ok: false,
      message: "The subscription details are missing",
    });
  });
});

describe("F-074 tester boundaries (2026-12-09) — exact caps and scheme edges", () => {
  const VALID = {
    endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
    p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    auth: "aBcDeFgHiJkLmNoPqRsTuV",
    userAgent: "Mozilla/5.0 (iPhone)",
  };

  it("accepts values AT the caps — the refusals are strictly OVER them", () => {
    // The refusal predicates are `length > CAP`, so a value exactly at the
    // cap must pass (off-by-one would silently reject real subscriptions).
    const prefix = "https://fcm.googleapis.com/";
    const atEndpointCap = validateNewPushSubscription({
      ...VALID,
      endpoint: prefix + "a".repeat(PUSH_ENDPOINT_MAX_LENGTH - prefix.length),
    });
    expect(atEndpointCap).toEqual({
      ok: true,
      value: {
        endpoint: prefix + "a".repeat(PUSH_ENDPOINT_MAX_LENGTH - prefix.length),
        p256dh: VALID.p256dh,
        auth: VALID.auth,
        userAgent: VALID.userAgent,
      },
    });
    expect(
      validateNewPushSubscription({
        ...VALID,
        p256dh: "k".repeat(PUSH_KEY_MAX_LENGTH),
        auth: "a".repeat(PUSH_KEY_MAX_LENGTH),
      }).ok,
    ).toBe(true);
    expect(
      validateNewPushSubscription({
        ...VALID,
        userAgent: "M".repeat(USER_AGENT_MAX_LENGTH),
      }).ok,
    ).toBe(true);
  });

  it("refuses non-https schemes that still parse as URLs (javascript:, ws:, data:)", () => {
    // The URL-parse step must not become a bypass: a `javascript:` endpoint
    // parses fine as a URL and must still die on the https check.
    for (const endpoint of [
      "javascript:alert(1)",
      "ws://fcm.googleapis.com",
      "data:text/plain,hi",
    ]) {
      expect(validateNewPushSubscription({ ...VALID, endpoint })).toEqual({
        ok: false,
        message: "The subscription endpoint must be a secure (https) URL",
      });
    }
  });

  it("accepts an uppercase HTTPS scheme (URL normalization is correct here)", () => {
    const result = validateNewPushSubscription({
      ...VALID,
      endpoint: "HTTPS://fcm.googleapis.com/fcm/send/abc123",
    });
    expect(result.ok).toBe(true);
  });

  it("refuses whitespace-only key material as missing, not as over-length", () => {
    expect(
      validateNewPushSubscription({ ...VALID, p256dh: "   " }),
    ).toEqual({ ok: false, message: "The subscription key is missing" });
    expect(
      validateNewPushSubscription({ ...VALID, auth: "   " }),
    ).toEqual({ ok: false, message: "The subscription auth secret is missing" });
  });

  it("refuses a null toggle (present but not coercible) instead of treating it as absent", () => {
    // `null !== undefined`: the field IS provided, so the refusal — not the
    // default — must win.
    const result = validateNotificationPreferencesUpdate({
      pushEnabled: null,
    });
    expect(result).toEqual({
      ok: false,
      message: "Choose on or off for push",
    });
  });
});
