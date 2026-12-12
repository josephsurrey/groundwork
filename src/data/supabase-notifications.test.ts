import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseAuthSession,
  SupabaseNotificationPreferencesInsert,
  SupabaseNotificationPreferencesRow,
  SupabaseNotificationPreferencesSelectQuery,
  SupabaseNotificationPreferencesUpdate,
  SupabaseNotificationPreferencesUpdateQuery,
  SupabasePushSubscriptionInsert,
  SupabasePushSubscriptionRow,
  SupabasePushSubscriptionUpdate,
  SupabasePushSubscriptionsDeleteQuery,
  SupabasePushSubscriptionsSelectQuery,
  SupabasePushSubscriptionsUpdateQuery,
} from "./supabase-client";
import type { SupabaseDataClient } from "./supabase";
import { createSupabaseData } from "./supabase";
import type { GroundworkConnectivity } from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkNewPushSubscription } from "./notification-types";

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

/** Deterministic manual connectivity (notifications stay online-managed). */
function manualConnectivity(online: boolean): GroundworkConnectivity & {
  setOnline(online: boolean): void;
} {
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

interface MockOptions {
  session?: SupabaseAuthSession | null;
  preferenceRows?: SupabaseNotificationPreferencesRow[] | null;
  prefsSelectError?: { message: string } | null;
  prefsInsertError?: { message: string } | null;
  prefsUpdateError?: { message: string } | null;
  subscriptionRows?: SupabasePushSubscriptionRow[] | null;
  subSelectError?: { message: string } | null;
  subInsertError?: { message: string } | null;
  subUpdateError?: { message: string } | null;
  subDeleteError?: { message: string } | null;
}

/** Deterministic mock client (no network) with the notification-table mocks. */
function mockClient(options: MockOptions = {}) {
  const getSession = vi.fn(() =>
    Promise.resolve({
      data: { session: options.session ?? null },
      error: null,
    }),
  );

  const prefsInsert = vi.fn<
    (
      row: SupabaseNotificationPreferencesInsert,
    ) => Promise<{ error: { message: string } | null }>
  >(() => Promise.resolve({ error: options.prefsInsertError ?? null }));
  const prefsSelectResult = {
    data: options.preferenceRows ?? null,
    error: options.prefsSelectError ?? null,
  };
  const prefsSelectQuery: SupabaseNotificationPreferencesSelectQuery = {
    eq: vi.fn(() => prefsSelectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(prefsSelectResult).then(onFulfilled, onRejected),
  };
  const prefsSelect = vi.fn(() => prefsSelectQuery);
  const prefsUpdateResult = { error: options.prefsUpdateError ?? null };
  const prefsUpdateQuery: SupabaseNotificationPreferencesUpdateQuery = {
    eq: vi.fn(() => prefsUpdateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(prefsUpdateResult).then(onFulfilled, onRejected),
  };
  const prefsUpdate = vi.fn<
    (
      row: SupabaseNotificationPreferencesUpdate,
    ) => SupabaseNotificationPreferencesUpdateQuery
  >(() => prefsUpdateQuery);

  const subInsert = vi.fn<
    (
      row: SupabasePushSubscriptionInsert,
    ) => Promise<{ error: { message: string } | null }>
  >(() => Promise.resolve({ error: options.subInsertError ?? null }));
  const subSelectResult = {
    data: options.subscriptionRows ?? null,
    error: options.subSelectError ?? null,
  };
  const subSelectQuery: SupabasePushSubscriptionsSelectQuery = {
    eq: vi.fn(() => subSelectQuery),
    order: vi.fn(() => subSelectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(subSelectResult).then(onFulfilled, onRejected),
  };
  const subSelect = vi.fn(() => subSelectQuery);
  const subUpdateResult = { error: options.subUpdateError ?? null };
  const subUpdateQuery: SupabasePushSubscriptionsUpdateQuery = {
    eq: vi.fn(() => subUpdateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(subUpdateResult).then(onFulfilled, onRejected),
  };
  const subUpdate = vi.fn<
    (
      row: SupabasePushSubscriptionUpdate,
    ) => SupabasePushSubscriptionsUpdateQuery
  >(() => subUpdateQuery);
  const subDeleteResult = { error: options.subDeleteError ?? null };
  const subDeleteQuery: SupabasePushSubscriptionsDeleteQuery = {
    eq: vi.fn(() => subDeleteQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(subDeleteResult).then(onFulfilled, onRejected),
  };
  const subDelete = vi.fn(() => subDeleteQuery);

  const from = vi.fn((table: string) =>
    table === "notification_preferences"
      ? { insert: prefsInsert, select: prefsSelect, update: prefsUpdate }
      : table === "push_subscriptions"
        ? { insert: subInsert, select: subSelect, update: subUpdate, delete: subDelete }
        : // tasks/task_events slices: unused by the notification seam (it
          // stays online-managed — nothing rides the outbox).
          {
            insert: vi.fn(() => Promise.resolve({ error: null })),
            select: vi.fn(() => {
              throw new Error("unexpected tasks read");
            }),
            update: vi.fn(),
          },
  );
  const client: SupabaseDataClient = {
    auth: {
      signInWithPassword: vi.fn(),
      signOut: vi.fn(),
      getSession,
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: vi.fn() },
  };
  return {
    client,
    createClient: vi.fn(() => client),
    prefsInsert,
    prefsSelect,
    prefsUpdate,
    subInsert,
    subSelect,
    subUpdate,
    subDelete,
    subDeleteQuery,
    from,
    getSession,
  };
}

function pmSession(): SupabaseAuthSession {
  // app_metadata.role is the authoritative role source (F-003 amendment,
  // 2026-11-30); user_metadata is display-only.
  return {
    user: {
      email: "pm@groundwork.test",
      app_metadata: { role: "property-manager" },
      user_metadata: { display_name: "Pat Manager", role: "gardening-team" },
    },
  };
}

function lawnSession(): SupabaseAuthSession {
  return {
    user: {
      email: "lawn@groundwork.test",
      app_metadata: { role: "lawn-team" },
    },
  };
}

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc123";

/** A subscription input as the browser's PushManager.subscribe() hands it over. */
function subscription(
  overrides: Partial<GroundworkNewPushSubscription> = {},
): GroundworkNewPushSubscription {
  return {
    endpoint: ENDPOINT,
    p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    auth: "aBcDeFgHiJkLmNoPqRsTuV",
    userAgent: "Mozilla/5.0 (iPhone)",
    ...overrides,
  };
}

/** A subscription row as migration 0009 stores it (F-074). */
function subscriptionRow(
  overrides: Partial<SupabasePushSubscriptionRow> = {},
): SupabasePushSubscriptionRow {
  return {
    id: "33333333-3333-3333-3333-333333333333",
    user_id: "pm@groundwork.test",
    village_key: DEFAULT_VILLAGE_KEY,
    endpoint: ENDPOINT,
    p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
    auth: "aBcDeFgHiJkLmNoPqRsTuV",
    user_agent: "Mozilla/5.0 (iPhone)",
    created_at: "2026-12-09T09:00:00.000Z",
    ...overrides,
  };
}

/** A preferences row as migration 0009 stores it (F-074). */
function preferenceRow(
  overrides: Partial<SupabaseNotificationPreferencesRow> = {},
): SupabaseNotificationPreferencesRow {
  return {
    user_id: "pm@groundwork.test",
    village_key: DEFAULT_VILLAGE_KEY,
    push_enabled: false,
    team_queue_push: false,
    digest_enabled: false,
    updated_at: "2026-12-09T09:00:00.000Z",
    ...overrides,
  };
}

describe("supabase notifications adapter (F-074, mocked client)", () => {
  function signedInLayer(
    session: SupabaseAuthSession | null,
    options: MockOptions = {},
    online = true,
  ) {
    const mock = mockClient({ session, ...options });
    const layer = createSupabaseData(CONFIG, {
      createClient: mock.createClient,
      connectivity: manualConnectivity(online),
    });
    return { layer, mock };
  }

  it("the owner saves a subscription: village-scoped row, client-minted id, key material (AC 2)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const result = await layer.notifications.savePushSubscription(subscription());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.subInsert).toHaveBeenCalledTimes(1);
    const row = mock.subInsert.mock.calls[0]?.[0] as SupabasePushSubscriptionInsert;
    expect(row).toMatchObject({
      village_key: "default",
      user_id: "pm@groundwork.test",
      endpoint: ENDPOINT,
      p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
      auth: "aBcDeFgHiJkLmNoPqRsTuV",
      user_agent: "Mozilla/5.0 (iPhone)",
    });
    expect(row.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(result.subscription).toMatchObject({
      id: row.id,
      userId: "pm@groundwork.test",
      villageKey: "default",
    });
  });

  it("re-saving the caller's own endpoint refreshes the keys instead of inserting (idempotence)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      subscriptionRows: [subscriptionRow()],
    });
    const result = await layer.notifications.savePushSubscription(
      subscription({
        p256dh: "NEW-KEY-MATERIAL",
        auth: "NEW-AUTH-SECRET",
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.subInsert).not.toHaveBeenCalled();
    expect(mock.subUpdate).toHaveBeenCalledTimes(1);
    expect(mock.subUpdate.mock.calls[0]?.[0]).toEqual({
      p256dh: "NEW-KEY-MATERIAL",
      auth: "NEW-AUTH-SECRET",
      user_agent: "Mozilla/5.0 (iPhone)",
    });
    expect(result.subscription.id).toBe(
      "33333333-3333-3333-3333-333333333333",
    );
    expect(result.subscription.createdAt).toBe("2026-12-09T09:00:00.000Z");
  });

  it("a re-registration without the device hint clears the stored user_agent (tester addition, 2026-12-09 — the stub's clearing path, mirrored)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      subscriptionRows: [subscriptionRow()],
    });
    const result = await layer.notifications.savePushSubscription(
      subscription({ userAgent: undefined }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.subUpdate).toHaveBeenCalledTimes(1);
    expect(mock.subUpdate.mock.calls[0]?.[0]).toEqual({
      p256dh: "BOrnIslgT2d8M5KZ5G7lV1nI4A2cRlYYbUh6xcaKNR1K",
      auth: "aBcDeFgHiJkLmNoPqRsTuV",
      user_agent: null,
    });
    expect(result.subscription.userAgent).toBeUndefined();
  });

  it("getMy reports the stored row, and the all-false defaults when none exists (§3)", async () => {
    const withRow = signedInLayer(pmSession(), {
      preferenceRows: [
        preferenceRow({ push_enabled: true, digest_enabled: true }),
      ],
    });
    const stored = await withRow.layer.notifications.getMyNotificationPreferences();
    expect(stored).toEqual({
      ok: true,
      preferences: {
        userId: "pm@groundwork.test",
        villageKey: "default",
        pushEnabled: true,
        teamQueuePush: false,
        digestEnabled: true,
        updatedAt: "2026-12-09T09:00:00.000Z",
      },
    });
    const withoutRow = signedInLayer(pmSession(), { preferenceRows: [] });
    const defaults =
      await withoutRow.layer.notifications.getMyNotificationPreferences();
    expect(defaults).toEqual({
      ok: true,
      preferences: {
        userId: "pm@groundwork.test",
        villageKey: "default",
        pushEnabled: false,
        teamQueuePush: false,
        digestEnabled: false,
        updatedAt: expect.any(String),
      },
    });
  });

  it("updateMy updates the existing row (stamping updated_at) or inserts a first one (§7.10)", async () => {
    const withRow = signedInLayer(pmSession(), {
      preferenceRows: [preferenceRow()],
    });
    const updated =
      await withRow.layer.notifications.updateMyNotificationPreferences({
        teamQueuePush: true,
      });
    expect(updated.ok).toBe(true);
    expect(withRow.mock.prefsUpdate).toHaveBeenCalledTimes(1);
    expect(withRow.mock.prefsUpdate.mock.calls[0]?.[0]).toEqual({
      team_queue_push: true,
      updated_at: expect.any(String),
    });
    expect(withRow.mock.prefsInsert).not.toHaveBeenCalled();

    const withoutRow = signedInLayer(pmSession(), { preferenceRows: [] });
    const created =
      await withoutRow.layer.notifications.updateMyNotificationPreferences({
        digestEnabled: true,
      });
    expect(created.ok).toBe(true);
    expect(withoutRow.mock.prefsInsert).toHaveBeenCalledTimes(1);
    const row = withoutRow.mock.prefsInsert.mock.calls[0]?.[0] as SupabaseNotificationPreferencesInsert;
    expect(row).toEqual({
      user_id: "pm@groundwork.test",
      village_key: "default",
      push_enabled: false,
      team_queue_push: false,
      digest_enabled: true,
      updated_at: expect.any(String),
    });
  });

  it("an invalid update/subscription refuses client-side without any request (AC 2)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    expect(
      await layer.notifications.updateMyNotificationPreferences({
        quietHours: "22:00-07:00",
      } as never),
    ).toMatchObject({ ok: false, reason: "invalid-input" });
    expect(
      await layer.notifications.savePushSubscription(
        subscription({ endpoint: "http://fcm.googleapis.com/x" }),
      ),
    ).toMatchObject({ ok: false, reason: "invalid-input" });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("listMy reads the caller's subscriptions, oldest first (AC 2)", async () => {
    const { layer, mock } = signedInLayer(lawnSession(), {
      subscriptionRows: [
        subscriptionRow({ user_agent: null }),
        subscriptionRow({
          id: "44444444-4444-4444-4444-444444444444",
          endpoint: "https://fcm.googleapis.com/fcm/send/2",
          created_at: "2026-12-09T10:00:00.000Z",
        }),
      ],
    });
    const result = await layer.notifications.listMyPushSubscriptions();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.subSelect).toHaveBeenCalledTimes(1);
    expect(result.subscriptions.map((s) => s.endpoint)).toEqual([
      ENDPOINT,
      "https://fcm.googleapis.com/fcm/send/2",
    ]);
    expect(result.subscriptions[0]?.userAgent).toBeUndefined();
    expect(result.subscriptions[1]?.userAgent).toBe("Mozilla/5.0 (iPhone)");
  });

  it("a lawn member manages their OWN rows — no role gate, ownership is the gate (§7.10; the F-066 G1 evidence, closed at the source)", async () => {
    const { layer, mock } = signedInLayer(lawnSession(), {
      preferenceRows: [],
    });
    const updated = await layer.notifications.updateMyNotificationPreferences({
      teamQueuePush: true,
    });
    expect(updated).toMatchObject({
      ok: true,
      preferences: { userId: "lawn@groundwork.test", teamQueuePush: true },
    });
    const saved = await layer.notifications.savePushSubscription(subscription());
    expect(saved).toMatchObject({
      ok: true,
      subscription: { userId: "lawn@groundwork.test" },
    });
    expect(mock.prefsInsert).toHaveBeenCalledTimes(1);
    expect(mock.subInsert).toHaveBeenCalledTimes(1);
  });

  it("signed-out callers are refused unauthorized on every method, with no request (AC 2)", async () => {
    const { layer, mock } = signedInLayer(null);
    const methods = layer.notifications;
    expect(await methods.getMyNotificationPreferences()).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(
      await methods.updateMyNotificationPreferences({} as never),
    ).toMatchObject({ ok: false, reason: "unauthorized" });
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
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("notifications stay online-managed: every method refuses offline and NOTHING rides the outbox (AC 3)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {}, false);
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
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("an unknown or foreign subscription id refuses delete with not-found (owner-only, AC 2)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      subscriptionRows: [],
    });
    const result = await layer.notifications.deletePushSubscription(
      "33333333-3333-3333-3333-333333333333",
    );
    expect(result).toEqual({
      ok: false,
      reason: "not-found",
      message: "No subscription found for this id",
    });
    expect(mock.subDelete).not.toHaveBeenCalled();
  });

  it("delete removes the caller's row once resolved (unsubscribe, deliverable 1)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      subscriptionRows: [subscriptionRow()],
    });
    const result = await layer.notifications.deletePushSubscription(
      "33333333-3333-3333-3333-333333333333",
    );
    expect(result).toEqual({ ok: true });
    expect(mock.subDelete).toHaveBeenCalledTimes(1);
    expect(mock.subDeleteQuery.eq).toHaveBeenCalledWith(
      "id",
      "33333333-3333-3333-3333-333333333333",
    );
  });

  it("a subscription without the device hint stores a null user_agent (§7.7 minimal PII)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const result = await layer.notifications.savePushSubscription(
      subscription({ userAgent: undefined }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const row = mock.subInsert.mock.calls[0]?.[0] as SupabasePushSubscriptionInsert;
    expect(row.user_agent).toBeNull();
    expect(result.subscription.userAgent).toBeUndefined();
  });

  it("an insert failure on save surfaces as unavailable, nothing queued (AC 2/AC 3)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      subInsertError: { message: "duplicate key value violates unique constraint" },
    });
    const result = await layer.notifications.savePushSubscription(subscription());
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message:
        "Could not save the subscription: duplicate key value violates unique constraint",
    });
    expect(
      mock.from.mock.calls.every(
        (call) =>
          call[0] === "notification_preferences" ||
          call[0] === "push_subscriptions",
      ),
    ).toBe(true);
  });

  it("write failures on the refresh and delete paths surface as unavailable (AC 3)", async () => {
    const refresh = signedInLayer(pmSession(), {
      subscriptionRows: [subscriptionRow()],
      subUpdateError: { message: "boom" },
    });
    expect(
      await refresh.layer.notifications.savePushSubscription(subscription()),
    ).toMatchObject({ ok: false, reason: "unavailable" });
    const removal = signedInLayer(pmSession(), {
      subscriptionRows: [subscriptionRow()],
      subDeleteError: { message: "boom" },
    });
    expect(
      await removal.layer.notifications.deletePushSubscription(
        "33333333-3333-3333-3333-333333333333",
      ),
    ).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("a preferences write failure surfaces as unavailable (AC 3)", async () => {
    const updateFailure = signedInLayer(pmSession(), {
      preferenceRows: [preferenceRow()],
      prefsUpdateError: { message: "boom" },
    });
    expect(
      await updateFailure.layer.notifications.updateMyNotificationPreferences({
        pushEnabled: true,
      }),
    ).toMatchObject({ ok: false, reason: "unavailable" });
    const insertFailure = signedInLayer(pmSession(), {
      preferenceRows: [],
      prefsInsertError: { message: "boom" },
    });
    expect(
      await insertFailure.layer.notifications.updateMyNotificationPreferences({
        pushEnabled: true,
      }),
    ).toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("transport errors surface as unavailable on every path, nothing queued (AC 3)", async () => {
    const selectError = signedInLayer(pmSession(), {
      prefsSelectError: { message: "boom" },
      subSelectError: { message: "boom" },
    });
    expect(await selectError.layer.notifications.getMyNotificationPreferences()).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await selectError.layer.notifications.updateMyNotificationPreferences({ pushEnabled: true })).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await selectError.layer.notifications.savePushSubscription(subscription())).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await selectError.layer.notifications.listMyPushSubscriptions()).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await selectError.layer.notifications.deletePushSubscription("x")).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    // Nothing rode the outbox: only the two notification tables were read.
    expect(
      selectError.mock.from.mock.calls.every(
        (call) =>
          call[0] === "notification_preferences" ||
          call[0] === "push_subscriptions",
      ),
    ).toBe(true);
  });
});

/**
 * F-077 (2026-12-12): the PM-only "send test digest" POSTs the caller's JWT
 * to the deployed daily-digest edge function (mode "test") and passes the
 * function's report through as the seam's truth — with the
 * unexpected-response guard the create-staff path pins. The fetch is
 * injectable (the F-003 precedent), so the contract pins without network.
 */
describe("supabase notifications adapter — sendTestDigest (F-077)", () => {
  const REPORT = {
    date: "2026-12-12",
    openCount: 2,
    overdueCount: 1,
    entries: [{ recipient: "pm@groundwork.test", outcome: "sent" }],
    errors: [],
  };

  function tokenSession(): SupabaseAuthSession {
    return { ...pmSession(), access_token: "pm-jwt" };
  }

  /** A fetch capture returning the given JSON body/status. */
  function fetchJson(
    body: unknown,
    status = 200,
  ): ReturnType<typeof vi.fn> & { calls: Array<{ url: string; init: RequestInit }> } {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(body), { status });
    });
    return Object.assign(fn, { calls });
  }

  function layerWithFetch(
    fetchFn: typeof fetch,
    options: { session?: SupabaseAuthSession | null; online?: boolean } = {},
  ) {
    const mock = mockClient({
      session: options.session === undefined ? tokenSession() : options.session,
    });
    return {
      layer: createSupabaseData(CONFIG, {
        createClient: mock.createClient,
        connectivity: manualConnectivity(options.online ?? true),
        fetchFn,
      }),
      fetchFn,
    };
  }

  it("offline is refused up front with no fetch (online-managed, the surface's rule)", async () => {
    const fetchFn = fetchJson({ ok: true, report: REPORT });
    const { layer } = layerWithFetch(fetchFn as unknown as typeof fetch, {
      online: false,
    });
    const result = await layer.notifications.sendTestDigest();
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    expect((fetchFn as { calls: unknown[] }).calls).toEqual([]);
  });

  it("signed out (no session token) is refused unauthorized with no fetch", async () => {
    const fetchFn = fetchJson({ ok: true, report: REPORT });
    const { layer } = layerWithFetch(fetchFn as unknown as typeof fetch, {
      session: null,
    });
    expect(await layer.notifications.sendTestDigest()).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to send a test digest",
    });
    expect((fetchFn as { calls: unknown[] }).calls).toEqual([]);
  });

  it("POSTs the JWT to the project's daily-digest function with mode test and passes a well-formed report through verbatim", async () => {
    const fetchFn = fetchJson({ ok: true, report: REPORT });
    const { layer } = layerWithFetch(fetchFn as unknown as typeof fetch);
    const result = await layer.notifications.sendTestDigest();
    expect(result).toEqual({ ok: true, report: REPORT });
    const { calls } = fetchFn as { calls: Array<{ url: string; init: RequestInit }> };
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${CONFIG.supabaseUrl}/functions/v1/daily-digest`);
    expect((calls[0].init.method)).toBe("POST");
    expect(calls[0].init.headers).toEqual({
      Authorization: "Bearer pm-jwt",
      apikey: CONFIG.supabaseAnonKey,
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ mode: "test" });
  });

  it("a malformed success body (missing report fields) refuses as unavailable — the seam never guesses a report", async () => {
    const fetchFn = fetchJson({ ok: true, report: { date: "2026-12-12" } });
    const { layer } = layerWithFetch(fetchFn as unknown as typeof fetch);
    const result = await layer.notifications.sendTestDigest();
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    if (!result.ok && result.reason === "unavailable") {
      expect(result.message).toMatch(/unexpected response/i);
    }
  });

  it("the function's refusals map by reason — unauthorized stays unauthorized, anything else is unavailable", async () => {
    const denied = fetchJson(
      { ok: false, reason: "unauthorized", message: "Not authorized" },
      403,
    );
    const deniedLayer = layerWithFetch(denied as unknown as typeof fetch);
    expect(await deniedLayer.layer.notifications.sendTestDigest()).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Not authorized",
    });
    const broken = fetchJson(
      { ok: false, reason: "digest-exploded", message: "boom" },
      500,
    );
    const brokenLayer = layerWithFetch(broken as unknown as typeof fetch);
    const result = await brokenLayer.layer.notifications.sendTestDigest();
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    if (!result.ok && result.reason === "unavailable") {
      expect(result.message).toBe("boom");
    }
  });

  it("a network failure or a non-JSON body surfaces as unavailable, never a throw", async () => {
    const failing = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    });
    const failingLayer = layerWithFetch(failing as unknown as typeof fetch);
    const refused = await failingLayer.layer.notifications.sendTestDigest();
    expect(refused).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "The digest service is unavailable",
    });
    const nonsense = vi.fn(async () => new Response("<html>502</html>", { status: 502 }));
    const nonsenseLayer = layerWithFetch(nonsense as unknown as typeof fetch);
    const unparseable = await nonsenseLayer.layer.notifications.sendTestDigest();
    expect(unparseable).toMatchObject({ ok: false, reason: "unavailable" });
  });
});
