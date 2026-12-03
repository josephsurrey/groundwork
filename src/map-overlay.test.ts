import { describe, expect, it } from "vitest";
import {
  boundsFromView,
  growBounds,
  shrinkBounds,
} from "./map-overlay";

const VIEW = { south: -37.815, west: 144.96, north: -37.811, east: 144.97 };

describe("overlay geometry (F-047 deliverable 4)", () => {
  it("boundsFromView copies the map view verbatim", () => {
    expect(boundsFromView(VIEW)).toEqual(VIEW);
    const copy = boundsFromView(VIEW);
    copy.south = 0;
    expect(VIEW.south).toBe(-37.815);
  });

  it("growBounds scales the box around its center by the step factor", () => {
    const grown = growBounds(VIEW);
    const centerLat = (VIEW.north + VIEW.south) / 2;
    expect(grown.north).toBeCloseTo(centerLat + (VIEW.north - VIEW.south) / 2 * 1.25, 10);
    expect(grown.south).toBeCloseTo(centerLat - (VIEW.north - VIEW.south) / 2 * 1.25, 10);
    expect(grown.east).toBeCloseTo((VIEW.east + VIEW.west) / 2 + (VIEW.east - VIEW.west) / 2 * 1.25, 10);
    expect(grown.west).toBeCloseTo((VIEW.east + VIEW.west) / 2 - (VIEW.east - VIEW.west) / 2 * 1.25, 10);
  });

  it("shrinkBounds is the inverse step of growBounds (one press back)", () => {
    const restored = shrinkBounds(growBounds(VIEW));
    expect(restored.south).toBeCloseTo(VIEW.south, 10);
    expect(restored.west).toBeCloseTo(VIEW.west, 10);
    expect(restored.north).toBeCloseTo(VIEW.north, 10);
    expect(restored.east).toBeCloseTo(VIEW.east, 10);
  });

  it("growing clamps at the poles without inverting the box", () => {
    const polar = { south: 88.5, west: 0, north: 89.9, east: 2 };
    const grown = growBounds(polar);
    expect(grown.north).toBeLessThanOrEqual(90);
    expect(grown.south).toBeLessThan(grown.north);
  });

  it("shrinking never inverts the box either", () => {
    const tiny = { south: 0, west: 0, north: 0.00001, east: 0.00001 };
    const shrunk = shrinkBounds(tiny);
    expect(shrunk.south).toBeLessThan(shrunk.north);
    expect(shrunk.west).toBeLessThan(shrunk.east);
  });
});
