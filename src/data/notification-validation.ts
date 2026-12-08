import type {
  GroundworkNewPushSubscription,
  GroundworkNotificationPreferencesUpdate,
} from "./notification-types";

/**
 * §7.10 validation (F-074, deliverable 3): the notification seam's inputs.
 * Refusal messages are field copy: short, plain, glove-friendly (design doc
 * §11) — the same policy as validateNewTask/validateNewZone.
 */

/** Endpoint cap: push-service URLs are long but bounded (URL-length sense). */
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

/**
 * Key-material caps: a P-256 uncompressed public key is ~87 base64url chars
 * and the auth secret ~22, with padding variants — the cap is generous on
 * purpose, the refusal only catches garbage.
 */
export const PUSH_KEY_MAX_LENGTH = 512;

/** The client-declared device hint (advisory metadata only, §7.7). */
export const USER_AGENT_MAX_LENGTH = 512;

/** The only fields updateMyNotificationPreferences accepts (F-074). */
const PREFERENCE_FIELDS: readonly string[] = [
  "pushEnabled",
  "teamQueuePush",
  "digestEnabled",
];

/** The only fields savePushSubscription accepts (F-074). */
const SUBSCRIPTION_FIELDS: readonly string[] = [
  "endpoint",
  "p256dh",
  "auth",
  "userAgent",
];

/**
 * Boolean coercion/validation (deliverable 3: "booleans coerced/
 * validated"): a boolean passes through; the strings "true"/"false" and
 * the numbers 1/0 coerce; anything else is refused rather than guessed.
 */
function coerceToggle(
  label: string,
  raw: unknown,
): { ok: true; value: boolean } | { ok: false; message: string } {
  if (typeof raw === "boolean") return { ok: true, value: raw };
  if (raw === "true") return { ok: true, value: true };
  if (raw === "false") return { ok: true, value: false };
  if (raw === 1) return { ok: true, value: true };
  if (raw === 0) return { ok: true, value: false };
  return { ok: false, message: `Choose on or off for ${label}` };
}

/** A non-empty trimmed string within the cap (the keys' shared shape). */
function validateKey(
  label: string,
  raw: unknown,
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: `The subscription ${label} is missing` };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: `The subscription ${label} is missing` };
  }
  if (trimmed.length > PUSH_KEY_MAX_LENGTH) {
    return { ok: false, message: `The subscription ${label} is not valid` };
  }
  return { ok: true, value: trimmed };
}

/**
 * Validates the per-user preferences update (F-074, §7.10): at least one of
 * the three toggles, every provided field a coercible boolean, NO unknown
 * fields. Takes `unknown` so a non-object input is refused, not crashed on.
 */
export function validateNotificationPreferencesUpdate(
  update: unknown,
):
  | { ok: true; value: GroundworkNotificationPreferencesUpdate }
  | { ok: false; message: string } {
  if (update === null || typeof update !== "object") {
    return { ok: false, message: "Nothing to change" };
  }
  const candidate = update as Record<string, unknown>;
  for (const field of Object.keys(candidate)) {
    if (!PREFERENCE_FIELDS.includes(field)) {
      return { ok: false, message: `${field} is not a notification setting` };
    }
  }
  const value: GroundworkNotificationPreferencesUpdate = {};
  if (candidate.pushEnabled !== undefined) {
    const toggle = coerceToggle("push", candidate.pushEnabled);
    if (!toggle.ok) return toggle;
    value.pushEnabled = toggle.value;
  }
  if (candidate.teamQueuePush !== undefined) {
    const toggle = coerceToggle("team-queue push", candidate.teamQueuePush);
    if (!toggle.ok) return toggle;
    value.teamQueuePush = toggle.value;
  }
  if (candidate.digestEnabled !== undefined) {
    const toggle = coerceToggle("the digest", candidate.digestEnabled);
    if (!toggle.ok) return toggle;
    value.digestEnabled = toggle.value;
  }
  if (Object.keys(value).length === 0) {
    return { ok: false, message: "Nothing to change" };
  }
  return { ok: true, value };
}

/**
 * Validates a saved web-push subscription (F-074, §7.10/§7.7): the endpoint
 * must be an https push-service URL, p256dh/auth non-empty strings, the
 * optional user_agent a bounded string, NO unknown fields. Takes `unknown`
 * so a non-object input is refused, not crashed on.
 */
export function validateNewPushSubscription(
  input: unknown,
):
  | { ok: true; value: GroundworkNewPushSubscription }
  | { ok: false; message: string } {
  if (input === null || typeof input !== "object") {
    return { ok: false, message: "The subscription details are missing" };
  }
  const candidate = input as Record<string, unknown>;
  for (const field of Object.keys(candidate)) {
    if (!SUBSCRIPTION_FIELDS.includes(field)) {
      return { ok: false, message: `${field} is not part of a subscription` };
    }
  }
  const endpointRaw = candidate.endpoint;
  if (typeof endpointRaw !== "string" || endpointRaw.trim().length === 0) {
    return { ok: false, message: "The subscription endpoint is missing" };
  }
  const endpointTrimmed = endpointRaw.trim();
  if (endpointTrimmed.length > PUSH_ENDPOINT_MAX_LENGTH) {
    return { ok: false, message: "The subscription endpoint is not valid" };
  }
  let parsed: URL;
  try {
    parsed = new URL(endpointTrimmed);
  } catch {
    return { ok: false, message: "The subscription endpoint is not a URL" };
  }
  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      message: "The subscription endpoint must be a secure (https) URL",
    };
  }
  const p256dh = validateKey("key", candidate.p256dh);
  if (!p256dh.ok) return p256dh;
  const auth = validateKey("auth secret", candidate.auth);
  if (!auth.ok) return auth;
  const value: GroundworkNewPushSubscription = {
    endpoint: endpointTrimmed,
    p256dh: p256dh.value,
    auth: auth.value,
  };
  if (candidate.userAgent !== undefined) {
    const userAgent = candidate.userAgent;
    if (typeof userAgent !== "string" || userAgent.trim().length === 0) {
      return { ok: false, message: "The device hint is not valid" };
    }
    if (userAgent.trim().length > USER_AGENT_MAX_LENGTH) {
      return { ok: false, message: "The device hint is not valid" };
    }
    value.userAgent = userAgent.trim();
  }
  return { ok: true, value };
}
