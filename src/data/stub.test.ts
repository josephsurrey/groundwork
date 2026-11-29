// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  STUB_FIXTURE_PASSWORD,
  STUB_SESSION_STORAGE_KEY,
  createStubData,
  type StubSeedUser,
  type StubStorage,
} from "./stub";

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

describe("stub auth (F-002)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  /** jsdom here may not expose localStorage; that test is skipped when absent. */
  const HAS_LOCAL_STORAGE = typeof localStorage !== "undefined";

  afterEach(() => {
    if (HAS_LOCAL_STORAGE) localStorage.clear();
  });

  it("signs in a seeded fixture user and returns the session", async () => {
    const layer = createStubData({ storage });
    const result = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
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
  });

  it("signs in each seeded fixture user with the shared fixture password", async () => {
    const layer = createStubData({ storage });
    for (const email of [
      "pm@groundwork.test",
      "gardener@groundwork.test",
      "lawn@groundwork.test",
    ]) {
      const result = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
      expect(result.ok).toBe(true);
    }
  });

  it("matches emails case-insensitively around surrounding whitespace", async () => {
    const layer = createStubData({ storage });
    const result = await layer.auth.signIn(
      "  Gardener@Groundwork.test ",
      STUB_FIXTURE_PASSWORD,
    );
    expect(result.ok).toBe(true);
  });

  it("rejects a wrong password with invalid-credentials", async () => {
    const layer = createStubData({ storage });
    await expect(
      layer.auth.signIn("pm@groundwork.test", "wrong-password"),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-credentials",
      message: "Invalid email or password",
    });
  });

  it("rejects an unknown email with invalid-credentials", async () => {
    const layer = createStubData({ storage });
    await expect(
      layer.auth.signIn("stranger@groundwork.test", STUB_FIXTURE_PASSWORD),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-credentials",
      message: "Invalid email or password",
    });
  });

  it("rejects a disabled account with the disabled reason", async () => {
    const disabledSeed: StubSeedUser = {
      email: "disabled@groundwork.test",
      displayName: "Dana Disabled",
      role: "gardening-team",
      enabled: false,
      password: STUB_FIXTURE_PASSWORD,
    };
    const layer = createStubData({
      storage,
      seedUsers: [disabledSeed],
    });
    await expect(
      layer.auth.signIn("disabled@groundwork.test", STUB_FIXTURE_PASSWORD),
    ).resolves.toEqual({
      ok: false,
      reason: "disabled",
      message: "This account has been disabled",
    });
  });

  it("persists the session so a reloaded stub observes it", async () => {
    const before = createStubData({ storage });
    await before.auth.signIn("gardener@groundwork.test", STUB_FIXTURE_PASSWORD);

    // Simulated reload: a brand-new stub instance over the same storage.
    const after = createStubData({ storage });
    await expect(after.auth.getSession()).resolves.toEqual({
      user: {
        email: "gardener@groundwork.test",
        displayName: "Gina Gardener",
        role: "gardening-team",
        enabled: true,
      },
    });
  });

  it("writes the session under the namespaced localStorage key", async () => {
    const layer = createStubData({ storage });
    await layer.auth.signIn("lawn@groundwork.test", STUB_FIXTURE_PASSWORD);
    expect(storage.map.has(STUB_SESSION_STORAGE_KEY)).toBe(true);
  });

  it("drops a persisted session for a user that is no longer a valid seed", async () => {
    storage.map.set(
      STUB_SESSION_STORAGE_KEY,
      JSON.stringify({
        user: { email: "stranger@groundwork.test", role: "lawn-team" },
      }),
    );
    const layer = createStubData({ storage });
    await expect(layer.auth.getSession()).resolves.toBeNull();
  });

  it("ignores corrupted persisted sessions", async () => {
    storage.map.set(STUB_SESSION_STORAGE_KEY, "{not json");
    const layer = createStubData({ storage });
    await expect(layer.auth.getSession()).resolves.toBeNull();
  });

  it("signOut clears the persisted session and a reload starts signed out", async () => {
    const before = createStubData({ storage });
    await before.auth.signIn("pm@groundwork.test", STUB_FIXTURE_PASSWORD);
    await before.auth.signOut();

    const after = createStubData({ storage });
    await expect(after.auth.getSession()).resolves.toBeNull();
    expect(storage.map.has(STUB_SESSION_STORAGE_KEY)).toBe(false);
  });

  it("notifies auth-change listeners on sign-in and sign-out", async () => {
    const layer = createStubData({ storage });
    const seen: Array<unknown> = [];
    layer.auth.onAuthChange((session) => seen.push(session));

    const result = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    await layer.auth.signOut();

    expect(seen).toEqual([
      result.ok ? result.session : null,
      null,
    ]);
  });

  it("stops notifying after unsubscribe and tolerates double-unsubscribe", async () => {
    const layer = createStubData({ storage });
    const seen: Array<unknown> = [];
    const unsubscribe = layer.auth.onAuthChange((session) =>
      seen.push(session),
    );
    unsubscribe();
    unsubscribe();

    await layer.auth.signIn("pm@groundwork.test", STUB_FIXTURE_PASSWORD);
    expect(seen).toEqual([]);
  });

  it("rejects an empty email and empty password with invalid-credentials", async () => {
    const layer = createStubData({ storage });
    await expect(layer.auth.signIn("", "")).resolves.toEqual({
      ok: false,
      reason: "invalid-credentials",
      message: "Invalid email or password",
    });
  });

  it("rejects a disabled account whose password is also wrong as invalid-credentials", async () => {
    // Documents check ordering: the password gate fires before the enabled gate.
    const disabledSeed: StubSeedUser = {
      email: "disabled@groundwork.test",
      displayName: "Dana Disabled",
      role: "gardening-team",
      enabled: false,
      password: STUB_FIXTURE_PASSWORD,
    };
    const layer = createStubData({ storage, seedUsers: [disabledSeed] });
    await expect(
      layer.auth.signIn("disabled@groundwork.test", "also-wrong"),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-credentials",
      message: "Invalid email or password",
    });
  });

  it("returns the canonical seed email even when signed in with different case", async () => {
    const layer = createStubData({ storage });
    const result = await layer.auth.signIn(
      "PM@GROUNDWORK.TEST",
      STUB_FIXTURE_PASSWORD,
    );
    expect(result.ok && result.session.user.email).toBe("pm@groundwork.test");
  });

  it("persists nothing and notifies nobody when sign-in fails", async () => {
    const layer = createStubData({ storage });
    const seen: Array<unknown> = [];
    layer.auth.onAuthChange((session) => seen.push(session));

    await layer.auth.signIn("pm@groundwork.test", "wrong-password");

    expect(storage.map.has(STUB_SESSION_STORAGE_KEY)).toBe(false);
    expect(seen).toEqual([]);
    await expect(layer.auth.getSession()).resolves.toBeNull();
  });

  it("drops a persisted session whose seed user has since been disabled", async () => {
    const enabled: StubSeedUser = {
      email: "temp@groundwork.test",
      displayName: "Temp User",
      role: "lawn-team",
      enabled: true,
      password: STUB_FIXTURE_PASSWORD,
    };
    const first = createStubData({ storage, seedUsers: [enabled] });
    await first.auth.signIn("temp@groundwork.test", STUB_FIXTURE_PASSWORD);

    // Account disabled before the simulated reload:
    const after = createStubData({
      storage,
      seedUsers: [{ ...enabled, enabled: false }],
    });
    await expect(after.auth.getSession()).resolves.toBeNull();
  });

  it("returns null from getSession on the same instance after signOut", async () => {
    const layer = createStubData({ storage });
    await layer.auth.signIn("pm@groundwork.test", STUB_FIXTURE_PASSWORD);
    await layer.auth.signOut();
    await expect(layer.auth.getSession()).resolves.toBeNull();
  });

  it("notifies every registered listener on sign-in and sign-out", async () => {
    const layer = createStubData({ storage });
    const first: Array<unknown> = [];
    const second: Array<unknown> = [];
    layer.auth.onAuthChange((session) => first.push(session));
    layer.auth.onAuthChange((session) => second.push(session));

    await layer.auth.signIn("lawn@groundwork.test", STUB_FIXTURE_PASSWORD);
    await layer.auth.signOut();

    expect(first).toHaveLength(2);
    expect(second).toEqual(first);
  });

  it.skipIf(!HAS_LOCAL_STORAGE)(
    "uses the real localStorage when no storage is injected",
    async () => {
    const layer = createStubData();
    await layer.auth.signIn("pm@groundwork.test", STUB_FIXTURE_PASSWORD);
    expect(localStorage.getItem(STUB_SESSION_STORAGE_KEY)).not.toBeNull();

    const reloaded = createStubData();
    await expect(reloaded.auth.getSession()).resolves.toMatchObject({
      user: { email: "pm@groundwork.test" },
    });

    await reloaded.auth.signOut();
    expect(localStorage.getItem(STUB_SESSION_STORAGE_KEY)).toBeNull();
    },
  );
});
