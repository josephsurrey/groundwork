import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseAuthClient,
  SupabaseAuthSession,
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
  const client: SupabaseAuthClient = {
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
  };
  return {
    client,
    callbacks,
    unsubscribe,
    signInWithPassword,
    signOut,
    createClient: vi.fn(() => client),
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
