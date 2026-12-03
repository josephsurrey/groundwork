import { describe, expect, it } from "vitest";
import {
  VILLA_PIN_THRESHOLD_M,
  distanceMeters,
  pointInPolygon,
  resolveNearestZone,
  resolveZoneAtPoint,
} from "./zone-resolve";
import type { GroundworkZone } from "./data/types";

// F-048 AC 2: the resolver logic is pinned by pure unit tests over fixture
// zones — containing polygon, nearest polygon, pin within threshold,
// no-match, and retired-zone exclusion (the spec's five required cases).
// Pure node suite (no jsdom pragma — the F-029 classification).

/** Fixture: a 0.001°-square zone around (51.5000, -0.1500) ~ 111 m wide. */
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

/** Fixture: a second zone south-east of PARK, not touching it. */
const GARDEN: GroundworkZone = {
  id: "zone-garden",
  villageKey: "default",
  kind: "zone",
  name: "Garden",
  points: [
    { lat: 51.49, lon: -0.14 },
    { lat: 51.491, lon: -0.14 },
    { lat: 51.491, lon: -0.139 },
    { lat: 51.49, lon: -0.139 },
  ],
  createdBy: "pm@groundwork.test",
  createdAt: "2026-12-04T09:00:00.000Z",
  retired: false,
};

/** Fixture: a villa pin just outside PARK's east edge. */
const VILLA_12: GroundworkZone = {
  id: "zone-villa-12",
  villageKey: "default",
  kind: "villa",
  name: "Villa 12",
  points: [{ lat: 51.5005, lon: -0.147 }],
  createdBy: "pm@groundwork.test",
  createdAt: "2026-12-04T09:00:00.000Z",
  retired: false,
};

/** Fixture: a retired zone overlapping PARK's polygon. */
const OLD_BED: GroundworkZone = {
  id: "zone-old-bed",
  villageKey: "default",
  kind: "zone",
  name: "Old flower bed",
  points: PARK.points,
  createdBy: "pm@groundwork.test",
  createdAt: "2026-12-04T09:00:00.000Z",
  retired: true,
};

const FIXTURES = [OLD_BED, VILLA_12, GARDEN, PARK];

describe("pointInPolygon (F-048 AC 2)", () => {
  it("a point inside the polygon reads inside", () => {
    expect(pointInPolygon({ lat: 51.5005, lon: -0.1495 }, PARK.points)).toBe(
      true,
    );
  });

  it("a point outside the polygon reads outside", () => {
    expect(pointInPolygon({ lat: 51.502, lon: -0.148 }, PARK.points)).toBe(
      false,
    );
  });

  it("a degenerate point list can never contain the point", () => {
    expect(
      pointInPolygon({ lat: 51.5005, lon: -0.1495 }, VILLA_12.points),
    ).toBe(false);
  });
});

describe("resolveZoneAtPoint (map-tap resolve, F-048 AC 2)", () => {
  it("a tap inside a polygon selects the containing zone", () => {
    const resolved = resolveZoneAtPoint(
      { lat: 51.5005, lon: -0.1495 },
      FIXTURES,
    );
    expect(resolved?.id).toBe("zone-park");
  });

  it("a retired zone overlapping the tap never wins (retired excluded)", () => {
    // OLD_BED shares PARK's polygon and precedes it in the fixture list —
    // only the active PARK may resolve.
    const resolved = resolveZoneAtPoint(
      { lat: 51.5005, lon: -0.1495 },
      FIXTURES,
    );
    expect(resolved?.id).not.toBe("zone-old-bed");
  });

  it("a tap within the villa threshold selects the villa", () => {
    // VILLA_12's pin, tapped a few metres away.
    const resolved = resolveZoneAtPoint(
      { lat: 51.5005, lon: -0.146999 },
      FIXTURES,
    );
    expect(resolved?.id).toBe("zone-villa-12");
  });

  it("a tap beyond the villa threshold is no match (pin threshold)", () => {
    const resolved = resolveZoneAtPoint(
      { lat: 51.5005, lon: -0.14 },
      FIXTURES,
    );
    expect(resolved).toBeNull();
  });

  it("a tap over no zone and no pin is no match", () => {
    const resolved = resolveZoneAtPoint({ lat: 51.48, lon: -0.16 }, FIXTURES);
    expect(resolved).toBeNull();
  });

  it("no zones resolves to null", () => {
    expect(
      resolveZoneAtPoint({ lat: 51.5005, lon: -0.1495 }, []),
    ).toBeNull();
  });
});

describe("resolveNearestZone (GPS auto-suggest, F-048 AC 2)", () => {
  it("a fix inside a polygon suggests the containing zone (containing wins)", () => {
    const suggested = resolveNearestZone(
      { lat: 51.5005, lon: -0.1495 },
      FIXTURES,
    );
    expect(suggested?.id).toBe("zone-park");
  });

  it("a fix outside every polygon suggests the nearest polygon", () => {
    // North of PARK by ~0.0005°: PARK's edge is nearer than GARDEN's.
    const suggested = resolveNearestZone({ lat: 51.5015, lon: -0.1495 }, FIXTURES);
    expect(suggested?.id).toBe("zone-park");
  });

  it("a fix within the villa threshold suggests the pin (nearest pin wins)", () => {
    // Outside GARDEN's polygon but within 25 m of a villa pin: the pin wins
    // (no polygon contains the fix).
    const suggested = resolveNearestZone(
      { lat: 51.4914, lon: -0.1395 },
      [
        { ...GARDEN, points: GARDEN.points },
        {
          ...VILLA_12,
          id: "zone-villa-garden",
          name: "Villa 9",
          points: [{ lat: 51.4912, lon: -0.1395 }],
        },
      ],
    );
    expect(suggested?.id).toBe("zone-villa-garden");
  });

  it("a fix far from every polygon suggests the nearest polygon (pins never drag)", () => {
    // Far from every polygon and every pin: the nearest POLYGON is the
    // suggestion (deliverable 4's nearest-polygon branch); villa pins are
    // threshold-bounded and never win from a distance.
    const suggested = resolveNearestZone({ lat: 51.48, lon: -0.16 }, FIXTURES);
    expect(suggested).not.toBeNull();
    expect(suggested?.kind).toBe("zone");
    expect(suggested?.id).not.toBe("zone-villa-12");
  });

  it("no zones means no suggestion (no-match)", () => {
    expect(resolveNearestZone({ lat: 51.5005, lon: -0.1495 }, [])).toBeNull();
  });

  it("a retired zone is never suggested (retired excluded)", () => {
    const suggested = resolveNearestZone({ lat: 51.5015, lon: -0.1495 }, [
      OLD_BED,
    ]);
    expect(suggested).toBeNull();
  });
});

describe("distanceMeters (F-048)", () => {
  it("zero between identical points", () => {
    expect(distanceMeters(VILLA_12.points[0], VILLA_12.points[0])).toBe(0);
  });

  it("one degree of latitude is about 111 km", () => {
    const metres = distanceMeters(
      { lat: 51.5, lon: 0 },
      { lat: 52.5, lon: 0 },
    );
    expect(metres).toBeGreaterThan(110_000);
    expect(metres).toBeLessThan(112_000);
  });

  it("the villa threshold is a small, glove-friendly distance", () => {
    expect(VILLA_PIN_THRESHOLD_M).toBeGreaterThan(0);
    expect(VILLA_PIN_THRESHOLD_M).toBeLessThanOrEqual(100);
  });
});
