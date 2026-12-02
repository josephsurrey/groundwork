import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { GroundworkTask } from "./types";
import { createDefaultOfflineStore } from "./offline";

/**
 * F-038 verification pass (gv-tester): the adapter-level offline-store
 * wiring guard. F-033's §7.9 durability contract ("nothing gets lost") rests
 * on WHICH store each adapter defaults to, and that choice had no pin:
 *
 *  - the Supabase (live) path must default to `createDefaultOfflineStore()`
 *    — the durable IndexedDB store in every browser — so offline captures
 *    survive an app restart on the path real phones will run;
 *  - the stub path deliberately defaults to `createInMemoryOfflineStore()`
 *    — the stub's session-bound contract, documented for the human in
 *    docs/testing/m4.md ("Tasks captured in stub mode live only for the
 *    current browser session") — and MUST NOT be quietly changed to durable
 *    (or the documented human guidance goes false) without this guard
 *    forcing a deliberate, same-commit change.
 *
 * The store-selection function's IndexedDB branch is pinned behaviourally in
 * offline-idb.test.ts ("uses IndexedDB when the global exists"); this file
 * pins the two ADAPTER defaults (source pins — the docs.test.ts precedent)
 * plus the in-memory fallback branch that the node suites run on.
 */

/** A minimal valid task for store round-trips (offline-idb.test.ts shape). */
function task(id: string): GroundworkTask {
  return {
    id,
    villageKey: "default",
    description: `Task ${id}`,
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: "2026-12-02T09:00:00.000Z",
  };
}

function sourceOf(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

describe("adapter-level offline-store wiring (F-038 verify guard)", () => {
  it("the live path's default offline store is the durable one (supabase.ts wires createDefaultOfflineStore)", () => {
    expect(sourceOf("./supabase.ts")).toMatch(
      /const offlineStore = deps\.offlineStore \?\? createDefaultOfflineStore\(\)/,
    );
  });

  it("the stub path's default offline store stays the documented in-memory one (stub.ts wiring; m4.md session-lifetime contract)", () => {
    expect(sourceOf("./stub.ts")).toMatch(
      /const offlineStore = options\.offlineStore \?\? createInMemoryOfflineStore\(\)/,
    );
  });

  it("createDefaultOfflineStore falls back to the in-memory store where indexedDB is absent (node suites never fake durability)", async () => {
    const globalWithIdb = globalThis as unknown as {
      indexedDB?: unknown;
    };
    const original = globalWithIdb.indexedDB;
    delete globalWithIdb.indexedDB;
    try {
      const first = createDefaultOfflineStore();
      await first.putTask(task("wiring-1"));
      expect((await first.listTasks()).map((r) => r.task.id)).toEqual([
        "wiring-1",
      ]);
      // A fresh boot over the same (absent) IDB environment shares nothing:
      // the fallback is memory, and the suite says so instead of pretending.
      const second = createDefaultOfflineStore();
      expect(await second.listTasks()).toEqual([]);
    } finally {
      if (original === undefined) {
        delete globalWithIdb.indexedDB;
      } else {
        globalWithIdb.indexedDB = original;
      }
    }
  });
});
