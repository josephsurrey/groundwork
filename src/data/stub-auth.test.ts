// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  STUB_ACCOUNTS_STORAGE_KEY,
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

// Identity/auth + accounts suites, split from data/stub.test.ts along the
// identity/auth seam (F-059, PROP-39); suites moved verbatim.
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

  // Skipped when jsdom does not expose localStorage (HAS_LOCAL_STORAGE is
  // false): the test asserts the real browser storage layer, which cannot run
  // without it. Gate: runs only when localStorage exists.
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

describe("stub accounts (F-003)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  /** jsdom here may not expose localStorage; that test is skipped when absent. */
  const HAS_LOCAL_STORAGE = typeof localStorage !== "undefined";

  /** Signs the property manager in so PM-only account calls are authorized. */
  async function asManager() {
    const layer = createStubData({ storage });
    const signedIn = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
    return layer;
  }

  it("lists the seed accounts for the property manager", async () => {
    const layer = await asManager();
    const result = await layer.accounts.listAccounts();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.accounts.map((account) => account.email)).toEqual([
      "gardener@groundwork.test",
      "lawn@groundwork.test",
      "pm@groundwork.test",
    ]);
    // Public users never carry the stub password.
    for (const account of result.accounts) {
      expect(account).not.toHaveProperty("password");
    }
  });

  it("creates an account and it appears in listAccounts with the chosen role", async () => {
    const layer = await asManager();
    const created = await layer.accounts.createAccount({
      email: "Nora@Groundwork.test",
      password: "harvest-2026",
      displayName: "  Nora Newgardener  ",
      role: "gardening-team",
    });
    expect(created).toEqual({
      ok: true,
      account: {
        email: "nora@groundwork.test",
        displayName: "Nora Newgardener",
        role: "gardening-team",
        enabled: true,
      },
    });
    const list = await layer.accounts.listAccounts();
    if (!list.ok) throw new Error("listAccounts failed");
    expect(
      list.accounts.find((account) => account.email === "nora@groundwork.test"),
    ).toEqual({
      email: "nora@groundwork.test",
      displayName: "Nora Newgardener",
      role: "gardening-team",
      enabled: true,
    });
  });

  it("a created account can sign in and its session survives a reload", async () => {
    const layer = await asManager();
    const created = await layer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "lawn-team",
    });
    if (!created.ok) throw new Error("createAccount failed");
    await layer.auth.signOut();

    const reloaded = createStubData({ storage });
    const result = await reloaded.auth.signIn(
      "nora@groundwork.test",
      "harvest-2026",
    );
    expect(result).toEqual({
      ok: true,
      session: {
        user: {
          email: "nora@groundwork.test",
          displayName: "Nora Newgardener",
          role: "lawn-team",
          enabled: true,
        },
      },
    });
    await expect(reloaded.auth.getSession()).resolves.toMatchObject({
      user: { email: "nora@groundwork.test" },
    });
  });

  it("rejects a non-PM caller with unauthorized (gardening-team and signed-out)", async () => {
    const layer = createStubData({ storage });
    await expect(layer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    })).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage staff accounts",
    });
    await expect(layer.accounts.listAccounts()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    await expect(layer.accounts.setAccountEnabled("pm@groundwork.test", false))
      .resolves.toMatchObject({ ok: false, reason: "unauthorized" });

    const gardenerLayer = createStubData({ storage });
    await gardenerLayer.auth.signIn("gardener@groundwork.test", STUB_FIXTURE_PASSWORD);
    await expect(gardenerLayer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    })).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
  });

  it("rejects duplicate emails case-insensitively", async () => {
    const layer = await asManager();
    await expect(layer.accounts.createAccount({
      email: "PM@groundwork.test",
      password: "harvest-2026",
      displayName: "Pat Manager",
      role: "property-manager",
    })).resolves.toEqual({
      ok: false,
      reason: "duplicate-email",
      message: "An account with this email already exists",
    });
  });

  it("rejects invalid input: bad email, empty display name, bad role, short password", async () => {
    const layer = await asManager();
    const base = {
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    } as const;
    await expect(
      layer.accounts.createAccount({ ...base, email: "not-an-email" }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    await expect(
      layer.accounts.createAccount({
        ...base,
        email: "nora@groundwork.test",
        displayName: "   ",
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Enter a display name",
    });
    await expect(
      layer.accounts.createAccount({
        ...base,
        email: "nora@groundwork.test",
        role: "resident" as never,
      }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    await expect(
      layer.accounts.createAccount({
        email: "nora@groundwork.test",
        password: "short",
        displayName: base.displayName,
        role: base.role,
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Password must be at least 8 characters",
    });
  });

  it("a disabled account cannot sign in and gets a clear error", async () => {
    const layer = await asManager();
    await layer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    });
    const disabled = await layer.accounts.setAccountEnabled(
      "nora@groundwork.test",
      false,
    );
    expect(disabled).toMatchObject({ ok: true, account: { enabled: false } });

    const reloaded = createStubData({ storage });
    await expect(
      reloaded.auth.signIn("nora@groundwork.test", "harvest-2026"),
    ).resolves.toEqual({
      ok: false,
      reason: "disabled",
      message: "This account has been disabled",
    });
  });

  it("setAccountEnabled toggles seed accounts and reports unknown ids", async () => {
    const layer = await asManager();
    const disabled = await layer.accounts.setAccountEnabled(
      "gardener@groundwork.test",
      false,
    );
    expect(disabled).toMatchObject({
      ok: true,
      account: { email: "gardener@groundwork.test", enabled: false },
    });
    const enabled = await layer.accounts.setAccountEnabled(
      "gardener@groundwork.test",
      true,
    );
    expect(enabled).toMatchObject({ ok: true, account: { enabled: true } });
    await expect(
      layer.accounts.setAccountEnabled("ghost@groundwork.test", false),
    ).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No account found for this email",
    });
  });

  it("reports unavailable instead of silently dropping a create when storage fails", async () => {
    const layer = await asManager();
    storage.setItem = () => {
      throw new Error("quota");
    };
    await expect(layer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    })).resolves.toMatchObject({ ok: false, reason: "unavailable" });
  });

  // Skipped when jsdom does not expose localStorage (HAS_LOCAL_STORAGE is
  // false): the test asserts persistence into real browser storage, which
  // cannot run without it. Gate: runs only when localStorage exists.
  it.skipIf(!HAS_LOCAL_STORAGE)(
    "persists created accounts in real localStorage under the namespaced key",
    async () => {
    const layer = createStubData();
    await layer.auth.signIn("pm@groundwork.test", STUB_FIXTURE_PASSWORD);
    await layer.accounts.createAccount({
      email: "nora@groundwork.test",
      password: "harvest-2026",
      displayName: "Nora Newgardener",
      role: "gardening-team",
    });
    expect(localStorage.getItem(STUB_ACCOUNTS_STORAGE_KEY)).toContain(
      "nora@groundwork.test",
    );
    },
  );

  it("accepts a password of exactly 8 characters and rejects 7 (boundary, gv-tester)", async () => {
    const layer = await asManager();
    await expect(layer.accounts.createAccount({
      email: "eight@groundwork.test",
      password: "12345678",
      displayName: "Eight Boundary",
      role: "gardening-team",
    })).resolves.toMatchObject({ ok: true });
    await expect(layer.accounts.createAccount({
      email: "seven@groundwork.test",
      password: "1234567",
      displayName: "Seven Boundary",
      role: "gardening-team",
    })).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Password must be at least 8 characters",
    });
  });

  it("fails safe when the PM disables their own account: the session does not survive (gv-tester)", async () => {
    // The provider has no guard against self-disable (flagged in the test
    // report) — but if it happens, the system must fail safe: a disabled
    // account has no valid session, not even the PM's own.
    const layer = await asManager();
    const disabled = await layer.accounts.setAccountEnabled(
      "pm@groundwork.test",
      false,
    );
    expect(disabled).toMatchObject({ ok: true, account: { enabled: false } });
    await expect(layer.auth.getSession()).resolves.toBeNull();
    await expect(layer.accounts.listAccounts()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("an empty accounts payload in storage falls back to seeds, not an empty list (gv-tester)", async () => {
    // Isolated fixture: custom seeds so this test is order-independent even
    // though the stub currently shares mutable seed objects across instances.
    storage.map.set(STUB_ACCOUNTS_STORAGE_KEY, "[]");
    const customSeeds: StubSeedUser[] = [
      {
        email: "own-pm@groundwork.test",
        displayName: "Own PM",
        role: "property-manager",
        enabled: true,
        password: STUB_FIXTURE_PASSWORD,
      },
    ];
    const layer = createStubData({ storage, seedUsers: customSeeds });
    const signedIn = await layer.auth.signIn(
      "own-pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
    const result = await layer.accounts.listAccounts();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.accounts.map((account) => account.email)).toEqual([
      "own-pm@groundwork.test",
    ]);
  });

  it("a FAILED disable does not leak into later instances (gv-tester)", async () => {
    // Regression test for a seed-aliasing bug (gv-tester, 2026-11-30):
    // readAccounts() returns aliases of the module-level seed objects when no
    // accounts payload is persisted yet, and setAccountEnabled mutates them in
    // place — so a disable whose WRITE FAILS is still reflected as applied
    // (list shows Disabled, sign-ins rejected as disabled) until reload, and
    // the mutation leaks into every later stub instance in the same JS
    // context. Correct behavior: a failed write leaves nothing behind.
    const customSeeds: StubSeedUser[] = [
      {
        email: "own-pm@groundwork.test",
        displayName: "Own PM",
        role: "property-manager",
        enabled: true,
        password: STUB_FIXTURE_PASSWORD,
      },
      {
        email: "own-gardener@groundwork.test",
        displayName: "Own Gardener",
        role: "gardening-team",
        enabled: true,
        password: STUB_FIXTURE_PASSWORD,
      },
    ];
    const layer = createStubData({ storage, seedUsers: customSeeds });
    const signedIn = await layer.auth.signIn(
      "own-pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");

    storage.setItem = () => {
      throw new Error("quota");
    };
    const disable = await layer.accounts.setAccountEnabled(
      "own-gardener@groundwork.test",
      false,
    );
    expect(disable).toMatchObject({ ok: false, reason: "unavailable" });

    // Nothing was persisted (the write failed): the seeds must be untouched —
    // a later instance over the same storage still signs the gardener in.
    const later = createStubData({ storage, seedUsers: customSeeds });
    await expect(
      later.auth.signIn("own-gardener@groundwork.test", STUB_FIXTURE_PASSWORD),
    ).resolves.toMatchObject({ ok: true });

    // And this instance's own list must still show the gardener enabled.
    const list = await layer.accounts.listAccounts();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    const gardener = list.accounts.find(
      (account) => account.email === "own-gardener@groundwork.test",
    );
    expect(gardener?.enabled).toBe(true);
  });
});
