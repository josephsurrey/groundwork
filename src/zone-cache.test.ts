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
