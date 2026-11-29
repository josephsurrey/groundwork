import { describe, expect, it } from "vitest";
import { createDataLayer, resolveDataProviderName } from "./index";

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

  it("reports sign-in as unavailable with the skeleton message", async () => {
    const layer = createDataLayer({});
    const result = await layer.auth.signIn(
      "pm@groundwork.test",
      "groundwork-dev",
    );
    expect(result).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Sign-in is not available yet",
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
});
