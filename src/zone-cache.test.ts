import { describe, expect, it } from "vitest";
import { ZONE_CACHE_KEY, createZoneCache } from "./zone-cache";
import type { GroundworkZone } from "./data/types";

// F-048 deliverable 5: the capture screen's last-known active-zones cache.
// Pure node suite (no jsdom pragma — the F-029 classification); tests
// inject a fake Storage, never the browser global.

const PARK: GroundworkZone = {
  id: "zone-park",
  villageKey: "default",
  kind: "zone",
  name: "Park",
  points: [
    { lat: 51.5, lon: -0.15 },
    { lat: 51.501, lon: -0.15 },
    { lat: 51.501, lon: -0.149 },
    { lat: 51.5, lon: -0.149 },
  ],
  createdBy: "pm@groundwork.test",
  createdAt: "2026-12-04T09:00:00.000Z",
  retired: false,
};

const VILLA: GroundworkZone = {
  ...PARK,
  id: "zone-villa-12",
  kind: "villa",
  name: "Villa 12",
  points: [{ lat: 51.5005, lon: -0.147 }],
};

/** An in-memory fake Storage (the injectable seam). */
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: () => null,
    removeItem: (key) => map.delete(key),
    setItem: (key, value) => map.set(key, value),
  };
}

describe("createZoneCache (F-048)", () => {
  it("a written list reads back with fresh copies", () => {
    const storage = fakeStorage();
    const cache = createZoneCache(storage);
    cache.write([PARK, VILLA]);
    const read = cache.read();
    expect(read).not.toBeNull();
    expect(read?.map((zone) => zone.id)).toEqual(["zone-park", "zone-villa-12"]);
    // Fresh copies: mutating the read does not corrupt the cache.
    read?.[0].points.pop();
    expect(cache.read()?.[0].points.length).toBe(PARK.points.length);
  });

  it("an empty store reads null", () => {
    expect(createZoneCache(fakeStorage()).read()).toBeNull();
  });

  it("unparseable JSON reads null (never throws)", () => {
    const storage = fakeStorage();
    storage.setItem(ZONE_CACHE_KEY, "{not json");
    expect(createZoneCache(storage).read()).toBeNull();
  });

  it("a parseable-but-field-missing record reads null (F-047 fallback pattern)", () => {
    const storage = fakeStorage();
    storage.setItem(ZONE_CACHE_KEY, JSON.stringify([{ id: "zone-1" }]));
    expect(createZoneCache(storage).read()).toBeNull();
  });

  it("a corrupted cache is dropped, then the next write rebuilds it", () => {
    const storage = fakeStorage();
    storage.setItem(ZONE_CACHE_KEY, "{not json");
    const cache = createZoneCache(storage);
    expect(cache.read()).toBeNull();
    expect(storage.getItem(ZONE_CACHE_KEY)).toBeNull();
    cache.write([PARK]);
    expect(cache.read()?.[0].name).toBe("Park");
  });

  it("a full/unavailable store never throws on write (best-effort)", () => {
    const storage = fakeStorage();
    storage.setItem = () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    const cache = createZoneCache(storage);
    expect(() => cache.write([PARK])).not.toThrow();
  });

  it("an absent Storage (node/jsdom-less) degrades to no-cache, never throws", () => {
    const cache = createZoneCache(undefined);
    expect(cache.read()).toBeNull();
    expect(() => cache.write([PARK])).not.toThrow();
  });
});

// F-060 (PROP-33): the failure-path branches the F-048 suite left dark.
// Still a pure node suite (no jsdom pragma — the F-029 classification).
describe("zone-cache failure paths (F-060, PROP-33)", () => {
  it("parseable JSON that is not an array reads null (never a crash)", () => {
    const storage = fakeStorage();
    storage.setItem(ZONE_CACHE_KEY, JSON.stringify({ zones: [PARK] }));
    expect(createZoneCache(storage).read()).toBeNull();
  });

  it("each missing field alone voids the record (every short-circuit covered)", () => {
    const full: Record<string, unknown> = {
      id: PARK.id,
      name: PARK.name,
      points: PARK.points,
      retired: PARK.retired,
    };
    for (const field of ["id", "name", "points", "retired"] as const) {
      const storage = fakeStorage();
      const broken = { ...full };
      delete broken[field];
      storage.setItem(ZONE_CACHE_KEY, JSON.stringify([broken]));
      expect(createZoneCache(storage).read(), `missing ${field}`).toBeNull();
    }
  });

  it("a null entry is treated as no cache (the ?? {} fallback, never a crash)", () => {
    const storage = fakeStorage();
    storage.setItem(ZONE_CACHE_KEY, JSON.stringify([null]));
    expect(createZoneCache(storage).read()).toBeNull();
  });

  it("an empty cached array reads back as an empty list (not null)", () => {
    const storage = fakeStorage();
    storage.setItem(ZONE_CACHE_KEY, "[]");
    expect(createZoneCache(storage).read()).toEqual([]);
  });

  it("a Storage that throws on read degrades to null (never throws)", () => {
    const storage = fakeStorage();
    storage.getItem = () => {
      throw new DOMException("denied", "SecurityError");
    };
    expect(createZoneCache(storage).read()).toBeNull();
  });

  it("the window.localStorage fallback backs a cache created with no storage arg", () => {
    // Node exposes no window; the test installs a stub carrying the fake
    // Storage so the fallback-selection branch (window.localStorage) runs.
    // It never touches a real browser global (none exists in node).
    const storage = fakeStorage();
    const scope = globalThis as unknown as {
      window?: { localStorage: Storage };
    };
    const previous = scope.window;
    scope.window = { localStorage: storage };
    try {
      const cache = createZoneCache();
      cache.write([PARK]);
      expect(cache.read()?.[0].id).toBe(PARK.id);
      expect(storage.getItem(ZONE_CACHE_KEY)).not.toBeNull();
    } finally {
      scope.window = previous;
    }
  });

  it("a cached record with non-object point elements never throws on read (gv-tester, F-060)", () => {
    // Validation depth is field-level only: `points` is checked for
    // array-ness, not its elements. The invariant that matters is the
    // cache's own contract: read() never throws on tampered storage, and
    // the result is null or a list of zones whose points are still arrays —
    // pinned durably so a future validation tightening (serving null
    // instead) stays green.
    const storage = fakeStorage();
    storage.setItem(
      ZONE_CACHE_KEY,
      JSON.stringify([{ ...PARK, points: [42, "north bed", null] }]),
    );
    const outcome = ((): GroundworkZone[] | null | "threw" => {
      try {
        return createZoneCache(storage).read();
      } catch {
        return "threw";
      }
    })();
    expect(outcome).not.toBe("threw");
    expect(
      outcome === null ||
        (Array.isArray(outcome) &&
          outcome.every((zone) => Array.isArray(zone.points))),
    ).toBe(true);
  });
});
