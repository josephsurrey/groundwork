import { describe, expect, it } from "vitest";
import { createDataLayer, resolveDataProviderName } from "./index";
import { createStubData } from "./stub";
import { createSupabaseData } from "./supabase";

describe("data provider selection", () => {
  it("resolves to the stub when Supabase env is absent", () => {
    expect(resolveDataProviderName({})).toBe("stub");
    expect(
      resolveDataProviderName({ supabaseUrl: "https://example.supabase.co" }),
    ).toBe("stub");
    expect(resolveDataProviderName({ supabaseAnonKey: "anon-key" })).toBe(
      "stub",
    );
  });

  it("resolves to supabase only when both env values are present", () => {
    expect(
      resolveDataProviderName({
        supabaseUrl: "https://example.supabase.co",
        supabaseAnonKey: "anon-key",
      }),
    ).toBe("supabase");
  });
});

describe("data layer", () => {
  it("boots cleanly when only the GROUNDWORK_DATA_URL hook is set", () => {
    const layer = createDataLayer({ backendUrl: "http://127.0.0.1:54321" });
    expect(layer.auth).toBeDefined();
  });

  it("rejects unknown credentials with invalid-credentials", async () => {
    const layer = createDataLayer({});
    const result = await layer.auth.signIn(
      "nobody@groundwork.test",
      "not-the-fixture-password",
    );
    expect(result).toEqual({
      ok: false,
      reason: "invalid-credentials",
      message: "Invalid email or password",
    });
  });

  it("starts with no session", async () => {
    const layer = createDataLayer({});
    await expect(layer.auth.getSession()).resolves.toBeNull();
  });

  it("unsubscribes auth-change listeners from the stub", () => {
    const layer = createDataLayer({});
    const unsubscribe = layer.auth.onAuthChange(() => {});
    expect(typeof unsubscribe).toBe("function");
    expect(() => unsubscribe()).not.toThrow();
  });

  it("refuses to build a supabase provider without full config (guard)", () => {
    expect(() => createSupabaseData({})).toThrowError(
      /VITE_SUPABASE_URL/,
    );
    expect(() =>
      createSupabaseData({ supabaseUrl: "https://example.supabase.co" }),
    ).toThrowError(/VITE_SUPABASE_ANON_KEY/);
  });

  it("stub signOut resolves and onAuthChange unsubscribe is idempotent", async () => {
    const layer = createStubData();
    await expect(layer.auth.signOut()).resolves.toBeUndefined();
    const unsubscribe = layer.auth.onAuthChange(() => {});
    unsubscribe();
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe("account seam (F-003)", () => {
  it("exposes no account-deletion method on any provider (§7.17: disable only)", () => {
    const layers = [
      createStubData({}),
      createSupabaseData({
        supabaseUrl: "https://example.supabase.co",
        supabaseAnonKey: "anon-key",
      }),
    ];
    for (const layer of layers) {
      expect(Object.keys(layer.accounts).sort()).toEqual([
        "createAccount",
        "listAccounts",
        "setAccountEnabled",
      ]);
      for (const method of Object.keys(layer.accounts)) {
        expect(method).not.toMatch(/delete|remove|destroy/i);
      }
    }
  });
});

describe("task seam (F-021)", () => {
  it("exposes exactly the lifecycle surface with no task-deletion or event-mutation method on any provider (§7.17)", () => {
    const layers = [
      createStubData({}),
      createSupabaseData({
        supabaseUrl: "https://example.supabase.co",
        supabaseAnonKey: "anon-key",
      }),
    ];
    for (const layer of layers) {
      expect(Object.keys(layer.tasks).sort()).toEqual([
        "assignTask",
        "claimTask",
        "completeTask",
        "createTask",
        "listQueues",
        "listRecentTasks",
        "listTaskEvents",
        "releaseTask",
        "updateTaskTags",
        "updateTaskZone",
      ]);
      for (const method of Object.keys(layer.tasks)) {
        expect(method).not.toMatch(/delete|remove|destroy/i);
      }
    }
  });
});
