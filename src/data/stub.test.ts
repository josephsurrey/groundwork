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
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkNewTask } from "./types";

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

describe("stub tasks (F-007)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  /** Signed-in gardener fixture + optional deterministic clock. */
  async function signedInLayer(now: () => string = () => new Date().toISOString()) {
    const layer = createStubData({ storage, now });
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture gardener sign-in failed");
    return layer;
  }

  const TASK_INPUT = {
    description: "Trim the hedge by villa 4",
    location: { source: "gps" as const, lat: 51.4, lon: -0.1 },
    resident: { unit: "Villa 4", luminRef: "LUM-123" },
  };

  it("starts with zero tasks", async () => {
    const layer = await signedInLayer();
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("captures a task and returns it from listRecentTasks (round-trip)", async () => {
    const layer = await signedInLayer(() => "2026-11-30T09:00:00.000Z");
    const created = await layer.tasks.createTask({
      ...TASK_INPUT,
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "hedge.jpg", mime: "image/jpeg" },
      ],
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    expect(created.task).toEqual({
      id: "task-0001",
      villageKey: "default",
      description: "Trim the hedge by villa 4",
      photoRefs: ["data:image/jpeg;base64,AQID"],
      location: { source: "gps", lat: 51.4, lon: -0.1 },
      status: "new",
      resident: { unit: "Villa 4", luminRef: "LUM-123" },
      createdBy: "gardener@groundwork.test",
      createdAt: "2026-11-30T09:00:00.000Z",
    });
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [created.task],
    });
  });

  it("captures a text-only task: no photos, location defaults to source none", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({ description: "Sweep the path" });
    if (!created.ok) throw new Error("createTask refused a text-only task");
    expect(created.task.photoRefs).toEqual([]);
    expect(created.task.location).toEqual({ source: "none" });
    expect(created.task.resident).toBeUndefined();
    expect(created.task.createdBy).toBe("gardener@groundwork.test");
  });

  it("refuses to create or list when signed out", async () => {
    const layer = createStubData({ storage });
    await expect(layer.tasks.createTask(TASK_INPUT)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to capture tasks",
    });
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see recent tasks",
    });
  });

  it("refuses again after sign-out (the persisted session is gone)", async () => {
    const layer = await signedInLayer();
    await layer.auth.signOut();
    await expect(layer.tasks.createTask(TASK_INPUT)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    await expect(layer.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("refuses the same invalid input as the supabase adapter", async () => {
    const layer = await signedInLayer();
    const refusals: Array<[GroundworkNewTask, string]> = [
      [{ description: "   " }, "Describe the task"],
      [{ description: "a".repeat(2001) }, "Describe the task in 2000 characters or fewer"],
      [
        {
          description: "x",
          photos: [
            { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
            { bytes: new Uint8Array([1]), filename: "b.jpg", mime: "image/jpeg" },
            { bytes: new Uint8Array([1]), filename: "c.jpg", mime: "image/jpeg" },
          ],
        },
        "Attach at most 2 photos",
      ],
      [
        {
          description: "x",
          photos: [{ bytes: new Uint8Array([1]), filename: "a.gif", mime: "image/gif" }],
        },
        "Photos must be JPEG, PNG, or WebP",
      ],
      [
        { description: "x", location: { source: "manual", note: "n".repeat(501) } },
        "Keep the location note within 500 characters",
      ],
      [
        { description: "x", resident: { unit: "u".repeat(201) } },
        "Keep the resident unit within 200 characters",
      ],
    ];
    for (const [badInput, message] of refusals) {
      const result = await layer.tasks.createTask(badInput);
      expect(result).toMatchObject({ ok: false, reason: "invalid-input", message });
    }
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("scopes the list to the village key (§7.15 phase 1: one village)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    const listed = await layer.tasks.listRecentTasks(10);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks).toHaveLength(1);
    expect(listed.tasks[0].villageKey).toBe(DEFAULT_VILLAGE_KEY);
  });

  it("lists newest-first and respects the limit", async () => {
    let tick = 0;
    const layer = await signedInLayer(
      () => `2026-11-30T09:0${tick++}:00.000Z`,
    );
    for (const description of ["first", "second", "third"]) {
      await layer.tasks.createTask({ description });
    }
    const two = await layer.tasks.listRecentTasks(2);
    if (!two.ok) throw new Error("listRecentTasks refused a valid list");
    expect(two.tasks.map((task) => task.description)).toEqual(["third", "second"]);
    const one = await layer.tasks.listRecentTasks(1);
    if (!one.ok) throw new Error("listRecentTasks refused a valid list");
    expect(one.tasks.map((task) => task.description)).toEqual(["third"]);
    await expect(layer.tasks.listRecentTasks(0)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("breaks same-createdAt ties newest-created-first", async () => {
    const layer = await signedInLayer(() => "2026-11-30T09:00:00.000Z");
    for (const description of ["first", "second", "third"]) {
      await layer.tasks.createTask({ description });
    }
    const listed = await layer.tasks.listRecentTasks(10);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks.map((task) => task.id)).toEqual([
      "task-0003",
      "task-0002",
      "task-0001",
    ]);
  });

  it("does not persist tasks across stub instances (in-memory by design)", async () => {
    const layer = await signedInLayer();
    await layer.tasks.createTask(TASK_INPUT);
    const later = await signedInLayer();
    await expect(later.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("returns copies: mutating a listed task does not affect stored state", async () => {
    const layer = await signedInLayer();
    await layer.tasks.createTask(TASK_INPUT);
    const first = await layer.tasks.listRecentTasks(10);
    if (!first.ok) throw new Error("listRecentTasks refused a valid list");
    first.tasks[0].description = "mutated";
    first.tasks[0].photoRefs.push("mutated");
    const second = await layer.tasks.listRecentTasks(10);
    if (!second.ok) throw new Error("listRecentTasks refused a valid list");
    expect(second.tasks[0].description).toBe("Trim the hedge by villa 4");
    expect(second.tasks[0].photoRefs).toHaveLength(0);
  });
});

describe("stub tasks — boundaries (gv-tester, F-007)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  async function signedInLayer(now: () => string = () => new Date().toISOString()) {
    const layer = createStubData({ storage, now });
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture gardener sign-in failed");
    return layer;
  }

  it("accepts a description of exactly 2000 characters and refuses 2001", async () => {
    const layer = await signedInLayer();
    const atCap = await layer.tasks.createTask({
      description: "a".repeat(2000),
    });
    expect(atCap).toMatchObject({ ok: true });
    if (atCap.ok) {
      expect(atCap.task.description).toHaveLength(2000);
    }
    await expect(
      layer.tasks.createTask({ description: "a".repeat(2001) }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Describe the task in 2000 characters or fewer",
    });
  });

  it("accepts exactly 2 photos (boundary) and stores both refs", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "two photos",
      photos: [
        { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
        { bytes: new Uint8Array([2]), filename: "b.png", mime: "image/png" },
      ],
    });
    if (!created.ok) throw new Error("createTask refused two valid photos");
    expect(created.task.photoRefs).toEqual([
      "data:image/jpeg;base64,AQ==",
      "data:image/png;base64,Ag==",
    ]);
  });

  it("accepts a location note of exactly 500 characters (boundary)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "x",
      location: { source: "manual", note: "n".repeat(500) },
    });
    if (!created.ok) throw new Error("createTask refused a 500-char note");
    expect(created.task.location.note).toHaveLength(500);
  });

  it("refuses non-finite lat/lon/accuracyM values", async () => {
    const layer = await signedInLayer();
    for (const location of [
      { source: "gps" as const, lat: Number.NaN, lon: 0 },
      { source: "gps" as const, lat: 0, lon: Number.POSITIVE_INFINITY },
      { source: "gps" as const, accuracyM: Number.NaN },
    ]) {
      await expect(
        layer.tasks.createTask({ description: "x", location }),
      ).resolves.toMatchObject({
        ok: false,
        reason: "invalid-input",
        message: "Enter a valid location",
      });
    }
    // Nothing was persisted by the refused creates.
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("refuses out-of-range lat/lon bounds (F-010)", async () => {
    const layer = await signedInLayer();
    for (const location of [
      { source: "gps" as const, lat: 90.000001, lon: 0 },
      { source: "gps" as const, lat: -90.000001, lon: 0 },
      { source: "gps" as const, lat: 0, lon: 180.000001 },
      { source: "gps" as const, lat: 0, lon: -180.000001 },
    ]) {
      await expect(
        layer.tasks.createTask({ description: "x", location }),
      ).resolves.toMatchObject({
        ok: false,
        reason: "invalid-input",
        message: "Enter a valid location",
      });
    }
    // Nothing was persisted by the refused creates.
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("accepts the exact lat/lon bounds and a GPS fix with a note together (F-010)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "x",
      location: {
        source: "gps",
        lat: 90,
        lon: 180,
        accuracyM: 0,
        note: "north pole, far side",
      },
    });
    if (!created.ok) throw new Error("createTask refused exact-bound coords");
    expect(created.task.location).toEqual({
      source: "gps",
      lat: 90,
      lon: 180,
      accuracyM: 0,
      note: "north pole, far side",
    });
  });

  it("accepts resident fields of exactly 200 characters (boundary)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "x",
      resident: { unit: "u".repeat(200), luminRef: "L".repeat(200) },
    });
    if (!created.ok) throw new Error("createTask refused 200-char fields");
    expect(created.task.resident?.unit).toHaveLength(200);
    expect(created.task.resident?.luminRef).toHaveLength(200);
  });

  it("treats negative, NaN, and fractional limits sanely (no crash, sane bounds)", async () => {
    const layer = await signedInLayer();
    await layer.tasks.createTask({ description: "x" });
    // Negative and NaN limits collapse to an empty list.
    await expect(layer.tasks.listRecentTasks(-1)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
    await expect(layer.tasks.listRecentTasks(Number.NaN)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
    // A fractional limit floors (1.9 -> 1 task); the app never sends one,
    // but the seam must not return an unbounded list for it.
    const fractional = await layer.tasks.listRecentTasks(1.9);
    expect(fractional.ok).toBe(true);
    if (fractional.ok) {
      expect(fractional.tasks).toHaveLength(1);
    }
  });

  it("refuses signed-out callers before validation (unauthorized wins over invalid-input)", async () => {
    const layer = createStubData({ storage });
    await expect(
      layer.tasks.createTask({ description: "   " }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to capture tasks",
    });
  });
});
