import { describe, expect, it } from "vitest";
import {
  isUnknownHash,
  resolveRoute,
  resolveTaskId,
  ROUTE_HASHES,
  taskDetailHash,
  TASK_HASH_PREFIX,
} from "./routes";

describe("route table (F-008)", () => {
  it("matches each known hash exactly", () => {
    expect(resolveRoute(ROUTE_HASHES.home)).toBe("home");
    expect(resolveRoute("#/")).toBe("home");
    expect(resolveRoute("")).toBe("home"); // first load, no fragment
    expect(resolveRoute("#/capture")).toBe("capture");
    expect(resolveRoute("#/accounts")).toBe("accounts");
    expect(resolveRoute("#/board")).toBe("board");
    expect(resolveRoute("#/map")).toBe("map");
    expect(resolveRoute("#/schedules")).toBe("schedules");
  });

  it("refuses map near-misses (F-046; exact matching)", () => {
    expect(resolveRoute("#/maps")).toBe("home");
    expect(resolveRoute("#/map/")).toBe("home");
    expect(resolveRoute("#/map?x=1")).toBe("home");
    expect(resolveRoute("#/MAP")).toBe("home");
    expect(isUnknownHash("#/maps")).toBe(true);
    expect(isUnknownHash("#/map")).toBe(false);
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

  it("refuses schedules near-misses (F-063; exact matching)", () => {
    expect(resolveRoute("#/schedule")).toBe("home");
    expect(resolveRoute("#/schedules2")).toBe("home");
    expect(resolveRoute("#/schedules/")).toBe("home");
    expect(resolveRoute("#/schedules?x=1")).toBe("home");
    expect(resolveRoute("#/SCHEDULES")).toBe("home"); // case-sensitive
    expect(isUnknownHash("#/schedule")).toBe(true);
    expect(isUnknownHash("#/schedules")).toBe(false);
  });

  it("flags only non-empty unknown hashes as unknown (no redirect for #/)", () => {
    expect(isUnknownHash("")).toBe(false);
    expect(isUnknownHash("#/")).toBe(false);
    expect(isUnknownHash("#/capture")).toBe(false);
    expect(isUnknownHash("#/accounts")).toBe(false);
    expect(isUnknownHash("#/map")).toBe(false);
  });

  it("round-trips every declared route through its canonical hash", () => {
    const declared: Array<[keyof typeof ROUTE_HASHES, string]> = [
      ["home", "home"],
      ["capture", "capture"],
      ["accounts", "accounts"],
      ["board", "board"],
      ["map", "map"],
      ["schedules", "schedules"],
      ["settings", "settings"],
    ];
    for (const [routeName, expectedRoute] of declared) {
      expect(resolveRoute(ROUTE_HASHES[routeName])).toBe(expectedRoute);
    }
  });
});

describe("task detail route (F-023)", () => {
  it("resolves #/task/<id> with a non-empty id and extracts the id", () => {
    expect(resolveRoute("#/task/task-0001")).toBe("task");
    expect(resolveTaskId("#/task/task-0001")).toBe("task-0001");
    expect(resolveRoute(taskDetailHash("abc-123"))).toBe("task");
    expect(resolveTaskId(taskDetailHash("abc-123"))).toBe("abc-123");
  });

  it("round-trips a built detail hash through the prefix and resolver", () => {
    for (const id of ["task-0001", "t1", "task-with-dashes"]) {
      const hash = taskDetailHash(id);
      expect(hash.startsWith(TASK_HASH_PREFIX)).toBe(true);
      expect(resolveRoute(hash)).toBe("task");
      expect(resolveTaskId(hash)).toBe(id);
    }
  });

  it("refuses task near-misses (exact-matching discipline, F-008)", () => {
    const nearMisses = [
      "#/task", // bare prefix, no id
      "#/task/", // empty id
      "#/tasks", // sibling word
      "#/task/x/", // trailing slash
      "#/task/x/y", // further path segment
      "#/task/x?y=1", // query suffix (same rule as #/board?x=1)
      "#/TASK/x", // case-sensitive
    ];
    for (const hash of nearMisses) {
      expect(resolveRoute(hash), hash).toBe("home");
      expect(resolveTaskId(hash), hash).toBeNull();
    }
  });

  it("treats a well-formed deep link as known and near-misses as unknown", () => {
    expect(isUnknownHash("#/task/task-0001")).toBe(false);
    expect(isUnknownHash(taskDetailHash("t1"))).toBe(false);
    // Near-misses are unknown so App normalizes their address bar to #/ —
    // a malformed deep link lands (and stays) on the home view.
    expect(isUnknownHash("#/task/")).toBe(true);
    expect(isUnknownHash("#/task")).toBe(true);
    expect(isUnknownHash("#/task/x/y")).toBe(true);
  });
});
