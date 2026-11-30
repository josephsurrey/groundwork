// Geo wrapper tests (F-010): granted / denied / unavailable / timeout paths,
// against an injected reader double — no real navigator.geolocation anywhere
// (jsdom has none; node neither). Text assertions only, per the text-only rule.
import { describe, expect, it, vi } from "vitest";
import { formatGeoFix, getCurrentFix, GEO_UNAVAILABLE_MESSAGE } from "./geo";
import type { GeoReader } from "./geo";

/** A Position-like object cast to the DOM type (tests never need a real one). */
function fakePosition(lat: number, lon: number, accuracy: number) {
  return {
    coords: { latitude: lat, longitude: lon, accuracy },
    timestamp: Date.now(),
    toJSON: () => ({}),
  } as unknown as GeolocationPosition;
}

/**
 * A reader double whose behavior is decided by the test: it captures the
 * success/error callbacks and invokes whichever the scenario chooses.
 */
function readerDouble(): { reader: GeoReader; succeed: (lat?: number, lon?: number) => void; fail: (code: number) => void } {
  let capture: {
    success: (position: GeolocationPosition) => void;
    error?: (error: GeolocationPositionError) => void;
  } | null = null;
  const reader: GeoReader = {
    getCurrentPosition: vi.fn((success, error) => {
      capture = { success, error };
    }),
  };
  return {
    reader,
    succeed: (lat = 51.5074, lon = -0.1278) => {
      capture?.success(fakePosition(lat, lon, 12));
    },
    fail: (code: number) => {
      capture?.error?.({ code, message: `code ${code}`, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as unknown as GeolocationPositionError);
    },
  };
}

describe("getCurrentFix (F-010)", () => {
  it("resolves the fix on the granted path, mapping coords to lat/lon/accuracyM", async () => {
    const double = readerDouble();
    const pending = getCurrentFix(double.reader);
    double.succeed(51.5074, -0.1278);
    await expect(pending).resolves.toEqual({
      ok: true,
      fix: { lat: 51.5074, lon: -0.1278, accuracyM: 12 },
    });
    expect(double.reader.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it("resolves the failure message on permission denied (code 1)", async () => {
    const double = readerDouble();
    const pending = getCurrentFix(double.reader);
    double.fail(1);
    await expect(pending).resolves.toEqual({ ok: false, message: GEO_UNAVAILABLE_MESSAGE });
  });

  it("resolves the failure message on position unavailable (code 2)", async () => {
    const double = readerDouble();
    const pending = getCurrentFix(double.reader);
    double.fail(2);
    await expect(pending).resolves.toEqual({ ok: false, message: GEO_UNAVAILABLE_MESSAGE });
  });

  it("resolves the failure message on timeout (code 3)", async () => {
    const double = readerDouble();
    const pending = getCurrentFix(double.reader);
    double.fail(3);
    await expect(pending).resolves.toEqual({ ok: false, message: GEO_UNAVAILABLE_MESSAGE });
  });

  it("resolves the failure message when no geolocation exists at all (plain-HTTP dev origin, jsdom)", async () => {
    await expect(getCurrentFix(undefined)).resolves.toEqual({
      ok: false,
      message: GEO_UNAVAILABLE_MESSAGE,
    });
  });

  it("refuses a malformed fix (non-finite coords) instead of persisting it", async () => {
    const double = readerDouble();
    const pending = getCurrentFix(double.reader);
    double.succeed(Number.NaN, -0.1278);
    await expect(pending).resolves.toEqual({ ok: false, message: GEO_UNAVAILABLE_MESSAGE });
  });

  // gv-tester (F-010): pins the §2 sub-30s claim — the wrapper must give up
  // on a fix well inside the capture budget and never wait forever.
  it("requests a high-accuracy fix with a 10s timeout and 30s maximumAge", async () => {
    const double = readerDouble();
    const pending = getCurrentFix(double.reader);
    double.succeed();
    await pending;
    expect(double.reader.getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  });
});

describe("formatGeoFix (F-010)", () => {
  it("renders the visible readout: coordinates as DOM text, never a map", () => {
    expect(formatGeoFix({ lat: 51.5074, lon: -0.1278, accuracyM: 12 })).toBe(
      "GPS: 51.5074, -0.1278 ±12 m",
    );
  });

  it("rounds accuracy and clamps coordinate noise to 4 decimals", () => {
    expect(
      formatGeoFix({ lat: 51.507401234, lon: -0.127812345, accuracyM: 12.6 }),
    ).toBe("GPS: 51.5074, -0.1278 ±13 m");
  });
});
