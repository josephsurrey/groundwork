import { describe, expect, it } from "vitest";
import {
  ZONE_NAME_MAX_LENGTH,
  validateNewZone,
  validateZoneUpdate,
} from "./zone-validation";
import type { GroundworkNewZone } from "./types";

/** A small right triangle — the smallest valid zone polygon. */
const POLYGON = [
  { lat: 51.4, lon: -0.1 },
  { lat: 51.41, lon: -0.1 },
  { lat: 51.4, lon: -0.09 },
];

const PIN = [{ lat: 51.42, lon: -0.11 }];

describe("validateNewZone (F-045)", () => {
  it("accepts a zone polygon of ≥3 ordered points", () => {
    const result = validateNewZone({ kind: "zone", name: "Rose garden", points: POLYGON });
    expect(result).toEqual({
      ok: true,
      value: { kind: "zone", name: "Rose garden", points: POLYGON },
    });
  });

  it("accepts a villa pin of exactly one point", () => {
    const result = validateNewZone({ kind: "villa", name: "Villa 4", points: PIN });
    expect(result.ok).toBe(true);
  });

  it("rejects a 2-point polygon with a clear error (AC 5)", () => {
    const result = validateNewZone({
      kind: "zone",
      name: "Too small",
      points: POLYGON.slice(0, 2),
    });
    expect(result).toEqual({
      ok: false,
      message: "A zone needs at least 3 points",
    });
  });

  it("rejects an empty polygon", () => {
    const result = validateNewZone({ kind: "zone", name: "Empty", points: [] });
    expect(result.ok).toBe(false);
  });

  it("rejects a villa with more than one point (pin = single point)", () => {
    const result = validateNewZone({
      kind: "villa",
      name: "Villa 4",
      points: [...PIN, { lat: 51.5, lon: -0.2 }],
    });
    expect(result).toEqual({
      ok: false,
      message: "A villa is marked with exactly one pin",
    });
  });

  it("rejects a missing kind", () => {
    const result = validateNewZone({
      kind: undefined as unknown as GroundworkNewZone["kind"],
      name: "No kind",
      points: POLYGON,
    });
    expect(result).toEqual({
      ok: false,
      message: "Choose whether this is a zone or a villa",
    });
  });

  it("rejects an unknown kind", () => {
    const result = validateNewZone({
      kind: "building" as GroundworkNewZone["kind"],
      name: "Unknown",
      points: POLYGON,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a missing or blank name", () => {
    const missing = validateNewZone({
      kind: "zone",
      name: "" as GroundworkNewZone["name"],
      points: POLYGON,
    });
    const blank = validateNewZone({
      kind: "zone",
      name: "   ",
      points: POLYGON,
    });
    expect(missing).toEqual({ ok: false, message: "Enter a zone name" });
    expect(blank).toEqual({ ok: false, message: "Enter a zone name" });
  });

  it("rejects a name over the bound", () => {
    const result = validateNewZone({
      kind: "zone",
      name: "z".repeat(ZONE_NAME_MAX_LENGTH + 1),
      points: POLYGON,
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ ok: false });
  });

  it("rejects points that are not a list", () => {
    const result = validateNewZone({
      kind: "zone",
      name: "Bad shape",
      points: "not-a-list" as unknown as GroundworkNewZone["points"],
    });
    expect(result.ok).toBe(false);
  });

  it("rejects malformed points (missing or out-of-range lat/lon)", () => {
    const noLat = validateNewZone({
      kind: "zone",
      name: "Bad point",
      points: [...POLYGON.slice(0, 2), { lon: -0.09 }] as unknown as GroundworkNewZone["points"],
    });
    const latOutOfRange = validateNewZone({
      kind: "zone",
      name: "Bad point",
      points: [...POLYGON.slice(0, 2), { lat: 91, lon: -0.09 }],
    });
    const lonOutOfRange = validateNewZone({
      kind: "villa",
      name: "Bad pin",
      points: [{ lat: 51.4, lon: -181 }],
    });
    const notANumber = validateNewZone({
      kind: "villa",
      name: "Bad pin",
      points: [{ lat: Number.NaN, lon: -0.2 }],
    });
    for (const result of [noLat, latOutOfRange, lonOutOfRange, notANumber]) {
      expect(result.ok).toBe(false);
    }
  });

  it("trims the name in the normalized value", () => {
    const result = validateNewZone({ kind: "zone", name: "  Rose garden  ", points: POLYGON });
    if (!result.ok) throw new Error("expected a valid zone");
    expect(result.value.name).toBe("Rose garden");
  });
});

describe("validateZoneUpdate (F-045)", () => {
  it("accepts a name-only edit and a points-only edit", () => {
    const nameOnly = validateZoneUpdate({ name: "Renamed" }, "zone");
    const pointsOnly = validateZoneUpdate({ points: POLYGON }, "zone");
    expect(nameOnly).toEqual({ ok: true, value: { name: "Renamed" } });
    expect(pointsOnly).toEqual({ ok: true, value: { points: POLYGON } });
  });

  it("validates points against the record's kind", () => {
    const polygonForVilla = validateZoneUpdate({ points: POLYGON }, "villa");
    const pinForZone = validateZoneUpdate({ points: PIN }, "zone");
    expect(polygonForVilla).toEqual({
      ok: false,
      message: "A villa is marked with exactly one pin",
    });
    expect(pinForZone).toEqual({
      ok: false,
      message: "A zone needs at least 3 points",
    });
  });

  it("rejects an empty edit with a clear error", () => {
    expect(validateZoneUpdate({}, "zone")).toEqual({
      ok: false,
      message: "Nothing to change",
    });
    expect(validateZoneUpdate({ name: "   " }, "zone")).toEqual({
      ok: false,
      message: "Enter a zone name",
    });
  });
});
