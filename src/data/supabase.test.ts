import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseDataClient,
  SupabaseAuthSession,
  SupabaseTaskEventRow,
  SupabaseTaskEventsInsert,
  SupabaseTaskRow,
  SupabaseTasksInsert,
  SupabaseTaskEventsSelectQuery,
  SupabaseTasksSelectQuery,
  SupabaseTasksUpdateQuery,
} from "./supabase";
import { createSupabaseData } from "./supabase";

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

function sbSession(
  overrides: Partial<SupabaseAuthSession["user"]> = {},
): SupabaseAuthSession {
  return {
    user: {
      email: "pm@groundwork.test",
      user_metadata: { display_name: "Pat Manager", role: "property-manager" },
      ...overrides,
    },
  };
}

/** Per-test behavior overrides for the tasks-path mocks. */
interface MockTaskOptions {
  upload?: { data: { path: string } | null; error: { message: string } | null };
  insertError?: { message: string } | null;
  rows?: SupabaseTaskRow[];
  selectError?: { message: string } | null;
  /** Lifecycle mutation writes (F-021). */
  updateError?: { message: string } | null;
  eventInsertError?: { message: string } | null;
  eventsRows?: SupabaseTaskEventRow[];
  eventsSelectError?: { message: string } | null;
}

/** Deterministic mock client (no network) with per-test behavior overrides. */
function mockClient(
  options: {
    signIn?: {
      data: { session: SupabaseAuthSession | null };
      error: { message: string; status?: number } | null;
    };
    getSession?: {
      data: { session: SupabaseAuthSession | null };
      error: { message: string; status?: number } | null;
    };
    throwOnSignIn?: unknown;
    tasks?: MockTaskOptions;
  } = {},
) {
  const callbacks: Array<
    (event: string, session: SupabaseAuthSession | null) => void
  > = [];
  const unsubscribe = vi.fn();
  const signInWithPassword = vi.fn(() => {
    if (options.throwOnSignIn) return Promise.reject(options.throwOnSignIn);
    return Promise.resolve(
      options.signIn ?? { data: { session: null }, error: null },
    );
  });
  const signOut = vi.fn(() => Promise.resolve({ error: null }));
  type UploadFn = (
    path: string,
    body: Uint8Array,
    opts?: { contentType?: string },
  ) => Promise<{
    data: { path: string } | null;
    error: { message: string } | null;
  }>;
  type InsertFn = (row: SupabaseTasksInsert) => Promise<{
    error: { message: string } | null;
  }>;
  const upload = vi.fn<UploadFn>(() =>
    Promise.resolve(
      options.tasks?.upload ?? {
        data: { path: "default/task/1-photo.jpg" },
        error: null,
      },
    ),
  );
  const insert = vi.fn<InsertFn>(() =>
    Promise.resolve({ error: options.tasks?.insertError ?? null }),
  );
  const tasksSelectResult = {
    data: options.tasks?.rows ?? null,
    error: options.tasks?.selectError ?? null,
  };
  const selectQuery: SupabaseTasksSelectQuery = {
    eq: vi.fn(() => selectQuery),
    order: vi.fn(() => selectQuery),
    limit: vi.fn(() => selectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(tasksSelectResult).then(onFulfilled, onRejected),
  };
  const select = vi.fn(() => selectQuery);
  type UpdateFn = (
    row: Partial<SupabaseTasksInsert>,
  ) => SupabaseTasksUpdateQuery;
  const updateResult = { error: options.tasks?.updateError ?? null };
  const updateQuery: SupabaseTasksUpdateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(updateResult).then(onFulfilled, onRejected),
  };
  const update = vi.fn<UpdateFn>(() => updateQuery);
  const eventInsert = vi.fn<(row: SupabaseTaskEventsInsert) => Promise<{
    error: { message: string } | null;
  }>>(() =>
    Promise.resolve({ error: options.tasks?.eventInsertError ?? null }),
  );
  const eventsSelectResult = {
    data: options.tasks?.eventsRows ?? null,
    error: options.tasks?.eventsSelectError ?? null,
  };
  const eventsSelectQuery: SupabaseTaskEventsSelectQuery = {
    eq: vi.fn(() => eventsSelectQuery),
    order: vi.fn(() => eventsSelectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(eventsSelectResult).then(onFulfilled, onRejected),
  };
  const eventsSelect = vi.fn(() => eventsSelectQuery);
  const storageFrom = vi.fn(() => ({
    upload,
    createSignedUrl: vi.fn(async () => ({ data: null, error: null })),
  }));
  // Table dispatch: task_events serves the events table, anything else the
  // tasks table (matches the adapter's overloaded from()).
  const from = vi.fn((table: string) =>
    table === "task_events"
      ? { insert: eventInsert, select: eventsSelect }
      : { insert, select, update },
  );
  const client: SupabaseDataClient = {
    auth: {
      signInWithPassword,
      signOut,
      getSession: vi.fn(() =>
        Promise.resolve(
          options.getSession ?? { data: { session: null }, error: null },
        ),
      ),
      onAuthStateChange: vi.fn((callback) => {
        callbacks.push(callback);
        return { data: { subscription: { unsubscribe } } };
      }),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: storageFrom },
  };
  return {
    client,
    callbacks,
    unsubscribe,
    signInWithPassword,
    signOut,
    createClient: vi.fn(() => client),
    upload,
    insert,
    select,
    update,
    eventInsert,
    eventsSelect,
    eventsSelectQuery,
    updateQuery,
    from,
    storageFrom,
    selectQuery,
  };
}

describe("supabase auth adapter (F-002, mocked client)", () => {
  it("maps a successful signInWithPassword to a Groundwork session", async () => {
    const mock = mockClient({
      signIn: { data: { session: sbSession() }, error: null },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });

    const result = await layer.auth.signIn(
      "pm@groundwork.test",
      "irrelevant-to-mock",
    );

    expect(result).toEqual({
      ok: true,
      session: {
        user: {
          email: "pm@groundwork.test",
          displayName: "Pat Manager",
          role: "property-manager",
          enabled: true,
        },
      },
    });
    expect(mock.signInWithPassword).toHaveBeenCalledWith({
      email: "pm@groundwork.test",
      password: "irrelevant-to-mock",
    });
  });

  it("falls back to the email local part and gardening-team when metadata is missing", async () => {
    const mock = mockClient({
      signIn: {
        data: { session: sbSession({ user_metadata: {} }) },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const result = await layer.auth.signIn("pm@groundwork.test", "pw");
    expect(
      result.ok && {
        displayName: result.session.user.displayName,
        role: result.session.user.role,
      },
    ).toEqual({ displayName: "pm", role: "gardening-team" });
  });

  it("rejects a 4xx auth error as invalid-credentials", async () => {
    const mock = mockClient({
      signIn: {
        data: { session: null },
        error: { message: "Invalid login credentials", status: 400 },
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    await expect(layer.auth.signIn("pm@groundwork.test", "nope")).resolves.toEqual(
      {
        ok: false,
        reason: "invalid-credentials",
        message: "Invalid email or password",
      },
    );
  });

  it("reports server errors (5xx) as unavailable", async () => {
    const mock = mockClient({
      signIn: {
        data: { session: null },
        error: { message: "Database is unavailable", status: 500 },
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    await expect(layer.auth.signIn("pm@groundwork.test", "pw")).resolves.toEqual(
      {
        ok: false,
        reason: "unavailable",
        message: "Sign-in is unavailable: Database is unavailable",
      },
    );
  });

  it("reports a missing session as unavailable", async () => {
    const mock = mockClient({
      signIn: { data: { session: null }, error: null },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    await expect(
      layer.auth.signIn("pm@groundwork.test", "pw"),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Sign-in returned no session",
    });
  });

  it("propagates client throws so the UI can show its generic error", async () => {
    const mock = mockClient({ throwOnSignIn: new Error("network down") });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    await expect(
      layer.auth.signIn("pm@groundwork.test", "pw"),
    ).rejects.toThrow("network down");
  });

  it("maps getSession to a session or null", async () => {
    const withSession = mockClient({
      getSession: { data: { session: sbSession() }, error: null },
    });
    const signedIn = createSupabaseData(CONFIG, {
      createClient: withSession.createClient,
    });
    await expect(signedIn.auth.getSession()).resolves.toEqual({
      user: {
        email: "pm@groundwork.test",
        displayName: "Pat Manager",
        role: "property-manager",
        enabled: true,
      },
    });

    const withoutSession = mockClient();
    const signedOut = createSupabaseData(CONFIG, {
      createClient: withoutSession.createClient,
    });
    await expect(signedOut.auth.getSession()).resolves.toBeNull();
  });

  it("delegates signOut to the supabase client", async () => {
    const mock = mockClient();
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    await expect(layer.auth.signOut()).resolves.toBeUndefined();
    expect(mock.signOut).toHaveBeenCalledTimes(1);
  });

  it("forwards auth-state changes as Groundwork sessions and unsubscribes", async () => {
    const mock = mockClient();
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const seen: Array<unknown> = [];
    layer.auth.onAuthChange((session) => seen.push(session));

    expect(mock.callbacks).toHaveLength(1);
    mock.callbacks[0]("SIGNED_IN", sbSession());
    mock.callbacks[0]("SIGNED_OUT", null);

    expect(seen).toEqual([
      {
        user: {
          email: "pm@groundwork.test",
          displayName: "Pat Manager",
          role: "property-manager",
          enabled: true,
        },
      },
      null,
    ]);

    const unsubscribe = layer.auth.onAuthChange(() => {});
    unsubscribe();
    expect(mock.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("falls back to the email local part when display_name is whitespace-only", async () => {
    const mock = mockClient({
      signIn: {
        data: {
          session: sbSession({
            email: "lawn@groundwork.test",
            user_metadata: { display_name: "   ", role: "lawn-team" },
          }),
        },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const result = await layer.auth.signIn("lawn@groundwork.test", "pw");
    expect(
      result.ok && {
        displayName: result.session.user.displayName,
        role: result.session.user.role,
      },
    ).toEqual({ displayName: "lawn", role: "lawn-team" });
  });

  it("falls back to gardening-team for an unrecognized role value", async () => {
    const mock = mockClient({
      signIn: {
        data: {
          session: sbSession({
            user_metadata: { display_name: "Pat Manager", role: "admin" },
          }),
        },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const result = await layer.auth.signIn("pm@groundwork.test", "pw");
    expect(result.ok && result.session.user.role).toBe("gardening-team");
  });

  it("treats any resolving session as enabled regardless of metadata", async () => {
    const mock = mockClient({
      signIn: {
        data: {
          session: sbSession({
            user_metadata: { display_name: "Pat Manager", enabled: false },
          }),
        },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const result = await layer.auth.signIn("pm@groundwork.test", "pw");
    expect(result.ok && result.session.user.enabled).toBe(true);
  });

  it("maps a session user without an email or metadata to empty display fields", async () => {
    const mock = mockClient({
      signIn: {
        data: { session: sbSession({ email: undefined, user_metadata: {} }) },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const result = await layer.auth.signIn("pm@groundwork.test", "pw");
    expect(
      result.ok && {
        email: result.session.user.email,
        displayName: result.session.user.displayName,
      },
    ).toEqual({ email: "", displayName: "" });
  });

  it("treats a status just below 4xx as unavailable and the 4xx upper edge as invalid-credentials", async () => {
    const below4xx = mockClient({
      signIn: {
        data: { session: null },
        error: { message: "gateway hiccup", status: 399 },
      },
    });
    const lower = createSupabaseData(CONFIG, {
      createClient: below4xx.createClient,
    });
    await expect(lower.auth.signIn("pm@groundwork.test", "pw")).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Sign-in is unavailable: gateway hiccup",
    });

    const upper4xx = mockClient({
      signIn: {
        data: { session: null },
        error: { message: "too many attempts", status: 499 },
      },
    });
    const upper = createSupabaseData(CONFIG, {
      createClient: upper4xx.createClient,
    });
    await expect(upper.auth.signIn("pm@groundwork.test", "pw")).resolves.toEqual({
      ok: false,
      reason: "invalid-credentials",
      message: "Invalid email or password",
    });
  });

  it("builds a real supabase-js client when no factory is injected (no network at construction)", () => {
    const layer = createSupabaseData(CONFIG);
    expect(layer.auth).toBeDefined();
    expect(typeof layer.auth.signIn).toBe("function");
    expect(typeof layer.auth.onAuthChange).toBe("function");
  });
});

// Live-path checks run only when both env values are present, so the gates
// stay deterministic on machines without Supabase credentials (F-002 spec).
const LIVE_URL = import.meta.env.VITE_SUPABASE_URL;
const LIVE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

// Skipped without runtime Supabase credentials (VITE_SUPABASE_URL +
// VITE_SUPABASE_ANON_KEY absent): the live path needs real project access,
// which is human-gated per F-006 amendment (c) — agents never supply
// credentials, so gates and CI always run with this block skipped.
// Gate: runs only when both env values are set.
describe.skipIf(!LIVE_URL || !LIVE_KEY)("live Supabase path", () => {
  it("resolves getSession against the configured project", async () => {
    const layer = createSupabaseData({
      supabaseUrl: LIVE_URL as string,
      supabaseAnonKey: LIVE_KEY as string,
    });
    const session = await layer.auth.getSession();
    expect(session === null || typeof session === "object").toBe(true);
  });
});

describe("supabase accounts adapter (F-003, mocked fetch)", () => {
  const TOKEN = "caller-jwt";

  /** Response-like object: the adapter only reads status and json(). */
  function jsonResponse(body: unknown, status = 200): Response {
    return { status, json: () => Promise.resolve(body) } as unknown as Response;
  }

  function layerWith(
    fetchFn: ReturnType<typeof vi.fn>,
    session: SupabaseAuthSession | null = {
      ...sbSession(),
      access_token: TOKEN,
    },
  ) {
    const mock = mockClient({
      getSession: { data: { session }, error: null },
    });
    return createSupabaseData(CONFIG, {
      createClient: mock.createClient,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
  }

  it("createAccount posts to the create-staff function with the caller's JWT", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({
        ok: true,
        account: {
          email: "nora@groundwork.test",
          displayName: "Nora Newgardener",
          role: "gardening-team",
          enabled: true,
        },
      }),
    );
    const layer = layerWith(fetchFn);

    const result = await layer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    });

    expect(result).toEqual({
      ok: true,
      account: {
        email: "nora@groundwork.test",
        displayName: "Nora Newgardener",
        role: "gardening-team",
        enabled: true,
      },
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://example.supabase.co/functions/v1/create-staff");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers.apikey).toBe("anon-key");
    expect(JSON.parse(String(init.body))).toEqual({
      action: "create",
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    });
  });

  it("listAccounts and setAccountEnabled pass the function's result through", async () => {
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) =>
      jsonResponse(
        String(init.body).includes('"list"')
          ? {
            ok: true,
            accounts: [
              {
                email: "pm@groundwork.test",
                displayName: "Pat Manager",
                role: "property-manager",
                enabled: true,
              },
            ],
          }
          : {
            ok: true,
            account: {
              email: "gardener@groundwork.test",
              displayName: "Gina Gardener",
              role: "gardening-team",
              enabled: false,
            },
          },
      ),
    );
    const layer = layerWith(fetchFn);

    await expect(layer.accounts.listAccounts()).resolves.toEqual({
      ok: true,
      accounts: [
        {
          email: "pm@groundwork.test",
          displayName: "Pat Manager",
          role: "property-manager",
          enabled: true,
        },
      ],
    });
    await expect(
      layer.accounts.setAccountEnabled("gardener@groundwork.test", false),
    ).resolves.toMatchObject({
      ok: true,
      account: { email: "gardener@groundwork.test", enabled: false },
    });
  });

  it("returns unauthorized without calling the function when signed out", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("must not be called");
    });
    const layer = layerWith(fetchFn, null);

    await expect(layer.accounts.listAccounts()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("maps network failures and malformed responses to unavailable", async () => {
    const failing = vi.fn(async () => {
      throw new Error("network down");
    });
    await expect(
      layerWith(failing).accounts.listAccounts(),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "The account service is unavailable",
    });

    const malformed = vi.fn(async () => jsonResponse("<html>oops", 502));
    await expect(
      layerWith(malformed).accounts.listAccounts(),
    ).resolves.toMatchObject({ ok: false, reason: "unavailable" });
  });

  it("passes through provider errors such as duplicate email", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(
        {
          ok: false,
          reason: "duplicate-email",
          message: "An account with this email already exists",
        },
        409,
      ),
    );
    const layer = layerWith(fetchFn);
    await expect(
      layer.accounts.createAccount({
        email: "pm@groundwork.test",
        password: "harvest-2026",
        displayName: "Pat Manager",
        role: "property-manager",
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "duplicate-email",
      message: "An account with this email already exists",
    });
  });

  it("passes through the function's unauthorized verdict for a non-PM session (gv-tester)", async () => {
    // The adapter does not police roles client-side; the function is the
    // authority (§7.12). Its unauthorized verdict must surface unchanged.
    const fetchFn = vi.fn(async () =>
      jsonResponse(
        {
          ok: false,
          reason: "unauthorized",
          message: "Only the property manager can manage staff accounts",
        },
        403,
      ),
    );
    const layer = layerWith(fetchFn);
    await expect(
      layer.accounts.createAccount({
        email: "nora@groundwork.test",
        password: "harvest-2026",
        displayName: "Nora Newgardener",
        role: "gardening-team",
      }),
    ).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("supabase session role precedence (F-003 rework, Amendment 2026-11-30)", () => {
  it("prefers app_metadata.role over the self-editable user_metadata.role", async () => {
    // user_metadata can be edited by the signed-in user themselves
    // (self-service profile update), so a self-granted
    // user_metadata.role="property-manager" must not win.
    const { createClient } = mockClient({
      getSession: {
        data: {
          session: sbSession({
            app_metadata: { role: "gardening-team" },
            user_metadata: {
              display_name: "Pat Manager",
              role: "property-manager",
            },
          }),
        },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient });
    const session = await layer.auth.getSession();
    expect(session?.user.role).toBe("gardening-team");
  });

  it("falls back to user_metadata.role only when app_metadata carries no role (hand-created accounts)", async () => {
    const { createClient } = mockClient({
      getSession: {
        data: {
          session: sbSession({
            app_metadata: {},
            user_metadata: {
              display_name: "Pat Manager",
              role: "property-manager",
            },
          }),
        },
        error: null,
      },
    });
    const layer = createSupabaseData(CONFIG, { createClient });
    const session = await layer.auth.getSession();
    expect(session?.user.role).toBe("property-manager");
  });
});

