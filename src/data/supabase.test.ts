import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseDataClient,
  SupabaseAuthSession,
  SupabaseTaskRow,
  SupabaseTasksInsert,
  SupabaseTasksSelectQuery,
} from "./supabase";
import { createSupabaseData } from "./supabase";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkNewTask } from "./types";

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
  const selectResult = {
    data: options.tasks?.rows ?? null,
    error: options.tasks?.selectError ?? null,
  };
  const selectQuery: SupabaseTasksSelectQuery = {
    eq: vi.fn(() => selectQuery),
    order: vi.fn(() => selectQuery),
    limit: vi.fn(() => selectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(selectResult).then(onFulfilled, onRejected),
  };
  const select = vi.fn(() => selectQuery);
  const storageFrom = vi.fn(() => ({ upload }));
  const from = vi.fn(() => ({ insert, select }));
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
    from,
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

function gardenerSession(): SupabaseAuthSession {
  return {
    user: {
      email: "gardener@groundwork.test",
      user_metadata: { display_name: "Gina Gardener", role: "gardening-team" },
    },
  };
}

const TASK_INPUT = {
  description: "Trim the hedge by villa 4",
  location: { source: "gps" as const, lat: 51.4, lon: -0.1 },
  resident: { unit: "Villa 4", luminRef: "LUM-123" },
};

function taskRow(overrides: Partial<SupabaseTaskRow> = {}): SupabaseTaskRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    village_key: DEFAULT_VILLAGE_KEY,
    description: "Trim the hedge by villa 4",
    photo_refs: ["default/11111111-1111-1111-1111-111111111111/1-hedge.jpg"],
    location_source: "gps",
    location_lat: 51.4,
    location_lon: -0.1,
    location_accuracy_m: 5,
    location_note: "by the gate",
    status: "new",
    resident_unit: "Villa 4",
    resident_lumin_ref: null,
    resident_requester_name: null,
    created_by: "gardener@groundwork.test",
    created_at: "2026-11-30T09:00:00.000Z",
    ...overrides,
  };
}

describe("supabase tasks adapter (F-007, mocked client)", () => {
  const CONFIG = {
    supabaseUrl: "https://example.supabase.co",
    supabaseAnonKey: "anon-key",
  };

  function signedInLayer(taskOptions: MockTaskOptions = {}) {
    const mock = mockClient({
      getSession: { data: { session: gardenerSession() }, error: null },
      tasks: taskOptions,
    });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    return { layer, mock };
  }

  it("creates a task: uploads each photo, then inserts a village-scoped row", async () => {
    const { layer, mock } = signedInLayer();
    const result = await layer.tasks.createTask({
      ...TASK_INPUT,
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "hedge.jpg", mime: "image/jpeg" },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.storageFrom).toHaveBeenCalledWith("task-photos");
    const path = mock.upload.mock.calls[0]?.[0];
    expect(path).toMatch(/^default\/[\w-]+\/1-hedge\.jpg$/);
    expect(mock.upload.mock.calls[0]?.[1]).toEqual(new Uint8Array([1, 2, 3]));
    expect(mock.upload.mock.calls[0]?.[2]).toEqual({ contentType: "image/jpeg" });
    expect(mock.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        village_key: "default",
        description: "Trim the hedge by villa 4",
        photo_refs: [path],
        location_source: "gps",
        location_lat: 51.4,
        location_lon: -0.1,
        location_accuracy_m: null,
        location_note: null,
        status: "new",
        resident_unit: "Villa 4",
        resident_lumin_ref: "LUM-123",
        resident_requester_name: null,
        created_by: "gardener@groundwork.test",
      }),
    );
    const row = mock.insert.mock.calls[0]?.[0];
    expect(result.task.photoRefs).toEqual(row?.photo_refs);
    expect(result.task).toMatchObject({
      villageKey: "default",
      description: "Trim the hedge by villa 4",
      location: { source: "gps", lat: 51.4, lon: -0.1 },
      status: "new",
      resident: { unit: "Villa 4", luminRef: "LUM-123" },
      createdBy: "gardener@groundwork.test",
    });
    expect(result.task.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("refuses signed-out callers before any network call", async () => {
    const mock = mockClient({ getSession: { data: { session: null }, error: null } });
    const layer = createSupabaseData(CONFIG, { createClient: mock.createClient });
    const created = await layer.tasks.createTask(TASK_INPUT);
    expect(created).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to capture tasks",
    });
    const listed = await layer.tasks.listRecentTasks(10);
    expect(listed).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see recent tasks",
    });
    expect(mock.upload).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.selectQuery.eq).not.toHaveBeenCalled();
  });

  it("refuses the same invalid input as the stub, touching no storage or table", async () => {
    const badInputs: GroundworkNewTask[] = [
      { description: "   " },
      { description: "a".repeat(2001) },
      {
        description: "x",
        photos: [
          { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([1]), filename: "b.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([1]), filename: "c.jpg", mime: "image/jpeg" },
        ],
      },
      {
        description: "x",
        photos: [{ bytes: new Uint8Array([1]), filename: "a.gif", mime: "image/gif" }],
      },
      {
        description: "x",
        location: { source: "manual" as const, note: "n".repeat(501) },
      },
      {
        description: "x",
        resident: { unit: "u".repeat(201) },
      },
      {
        description: "x",
        location: { source: "gps" as const, lat: Number.NaN, lon: 0 },
      },
      // F-010: out-of-range coordinate bounds are refused before any call.
      {
        description: "x",
        location: { source: "gps" as const, lat: 90.000001, lon: 0 },
      },
      {
        description: "x",
        location: { source: "gps" as const, lat: 0, lon: -180.000001 },
      },
    ];
    for (const badInput of badInputs) {
      const { layer, mock } = signedInLayer();
      const result = await layer.tasks.createTask(badInput);
      expect(result).toMatchObject({ ok: false, reason: "invalid-input" });
      expect(mock.upload).not.toHaveBeenCalled();
      expect(mock.insert).not.toHaveBeenCalled();
    }
  });

  it("accepts boundary-valid input: 2000-char description and exactly 2 photos reach the table (gv-tester)", async () => {
    const { layer, mock } = signedInLayer();
    const result = await layer.tasks.createTask({
      description: "a".repeat(2000),
      photos: [
        { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
        { bytes: new Uint8Array([2]), filename: "b.png", mime: "image/png" },
      ],
    });
    expect(result.ok).toBe(true);
    expect(mock.upload).toHaveBeenCalledTimes(2);
    expect(mock.insert).toHaveBeenCalledTimes(1);
    const row = mock.insert.mock.calls[0]?.[0];
    expect(row?.description).toHaveLength(2000);
    expect(row?.photo_refs).toHaveLength(2);
  });

  it("lists village-scoped rows newest-first via the ordered query", async () => {
    const { layer, mock } = signedInLayer({
      rows: [taskRow(), taskRow({ id: "22222222-2222-2222-2222-222222222222" })],
    });
    const listed = await layer.tasks.listRecentTasks(5);
    expect(listed.ok).toBe(true);
    expect(mock.selectQuery.eq).toHaveBeenCalledWith("village_key", "default");
    expect(mock.selectQuery.order).toHaveBeenCalledWith("created_at", {
      ascending: false,
    });
    expect(mock.selectQuery.limit).toHaveBeenCalledWith(5);
    if (!listed.ok) return;
    expect(listed.tasks).toHaveLength(2);
    expect(listed.tasks[0]).toEqual({
      id: "11111111-1111-1111-1111-111111111111",
      villageKey: "default",
      description: "Trim the hedge by villa 4",
      photoRefs: ["default/11111111-1111-1111-1111-111111111111/1-hedge.jpg"],
      location: {
        source: "gps",
        lat: 51.4,
        lon: -0.1,
        accuracyM: 5,
        note: "by the gate",
      },
      status: "new",
      resident: { unit: "Villa 4" },
      createdBy: "gardener@groundwork.test",
      createdAt: "2026-11-30T09:00:00.000Z",
    });
  });

  it("maps a minimal row: null resident/location columns collapse", async () => {
    const { layer } = signedInLayer({
      rows: [
        taskRow({
          photo_refs: null,
          location_source: null,
          location_lat: null,
          location_lon: null,
          location_accuracy_m: null,
          location_note: null,
          resident_unit: null,
          created_at: "2026-11-30T09:00:00.000Z",
        }),
      ],
    });
    const listed = await layer.tasks.listRecentTasks(1);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks[0].photoRefs).toEqual([]);
    expect(listed.tasks[0].location).toEqual({ source: "none" });
    expect(listed.tasks[0].resident).toBeUndefined();
  });

  it("maps a storage-upload failure to unavailable and inserts nothing", async () => {
    const { layer, mock } = signedInLayer({
      upload: { data: null, error: { message: "bucket missing" } },
    });
    const result = await layer.tasks.createTask({
      ...TASK_INPUT,
      photos: [{ bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" }],
    });
    expect(result).toMatchObject({
      ok: false,
      reason: "unavailable",
      message: "Could not save the photo: bucket missing",
    });
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it("maps an insert failure to unavailable", async () => {
    const { layer } = signedInLayer({ insertError: { message: "rls denied" } });
    const result = await layer.tasks.createTask(TASK_INPUT);
    expect(result).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task: rls denied",
    });
  });
});
