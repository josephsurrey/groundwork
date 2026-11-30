import { describe, expect, it } from "vitest";
import { isUnknownHash, resolveRoute, ROUTE_HASHES } from "./routes";

describe("route table (F-008)", () => {
  it("matches each known hash exactly", () => {
    expect(resolveRoute(ROUTE_HASHES.home)).toBe("home");
    expect(resolveRoute("#/")).toBe("home");
    expect(resolveRoute("")).toBe("home"); // first load, no fragment
    expect(resolveRoute("#/capture")).toBe("capture");
    expect(resolveRoute("#/accounts")).toBe("accounts");
    expect(resolveRoute("#/board")).toBe("board");
  });

  it("refuses prefix and near-miss matches (exact matching; F-004 PM verdict)", () => {
    expect(resolveRoute("#/accoun")).toBe("home");
    expect(resolveRoute("#/accounts2")).toBe("home");
    expect(resolveRoute("#/accounts/")).toBe("home");
    expect(resolveRoute("#/accounts?x=1")).toBe("home");
    expect(resolveRoute("#/captures")).toBe("home");
    expect(resolveRoute("#/capture/extra")).toBe("home");
    expect(resolveRoute("#/CAPTURE")).toBe("home"); // case-sensitive
  });

  it("resolves unknown hashes to home, deterministically", () => {
    for (const unknown of ["#/nope", "#/tasks", "#/nonsense"]) {
      expect(resolveRoute(unknown)).toBe("home");
      expect(isUnknownHash(unknown)).toBe(true);
    }
  });

  it("refuses board near-misses (F-022; exact matching)", () => {
    expect(resolveRoute("#/boards")).toBe("home");
    expect(resolveRoute("#/board/")).toBe("home");
    expect(resolveRoute("#/board?x=1")).toBe("home");
    expect(isUnknownHash("#/boards")).toBe(true);
    expect(isUnknownHash("#/board")).toBe(false);
  });

  it("flags only non-empty unknown hashes as unknown (no redirect for #/)", () => {
    expect(isUnknownHash("")).toBe(false);
    expect(isUnknownHash("#/")).toBe(false);
    expect(isUnknownHash("#/capture")).toBe(false);
    expect(isUnknownHash("#/accounts")).toBe(false);
  });

  it("round-trips every declared route through its canonical hash", () => {
    const declared: Array<[keyof typeof ROUTE_HASHES, string]> = [
      ["home", "home"],
      ["capture", "capture"],
      ["accounts", "accounts"],
      ["board", "board"],
    ];
    for (const [routeName, expectedRoute] of declared) {
      expect(resolveRoute(ROUTE_HASHES[routeName])).toBe(expectedRoute);
    }
  });
});
