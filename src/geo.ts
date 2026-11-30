/**
 * Thin wrapper around the browser's geolocation API (F-010, §7.5
 * GPS/free-pin). The wrapper exists so the capture screen (and its tests)
 * never touch `navigator.geolocation` directly: unit tests inject a fake
 * reader, the E2E harness mocks geolocation at the Playwright context level.
 *
 * §5 constraint: geolocation is a secure-context API — on plain-HTTP dev
 * origins (real phones on the LAN) the browser withholds it, and this module
 * surfaces that as an ordinary failure result. Capture must never block on
 * GPS (§2: capture stays sub-30s), so every failure resolves to a plain
 * result object, never a throw.
 */

/** A GPS fix, ready for the seam's `GroundworkTaskLocation`. */
export interface GeoFix {
  lat: number;
  lon: number;
  accuracyM: number;
}

export type GeoResult =
  | { ok: true; fix: GeoFix }
  | { ok: false; message: string };

/**
 * The slice of `navigator.geolocation` the app uses. Structural, so a test
 * double needs no cast and jsdom (which has no geolocation at all) can inject
 * one through the same shape.
 */
export interface GeoReader {
  getCurrentPosition(
    success: (position: GeolocationPosition) => void,
    error?: (error: GeolocationPositionError) => void,
    options?: PositionOptions,
  ): void;
}

/** The real browser reader; the injectable default. */
export function browserGeo(): GeoReader {
  return navigator.geolocation;
}

/**
 * Capture-form copy (§11: short, plain, glove-friendly). One message for
 * every failure — permission denied, position unavailable, timeout, or the
 * API being withheld entirely — because the recovery is identical: type
 * where it is instead (the manual location note is M2's free-pin).
 */
export const GEO_UNAVAILABLE_MESSAGE =
  "Location unavailable — you can type where this is";

/** Field options: a high-accuracy fix, but never a slow capture. */
const GEO_OPTIONS: PositionOptions = {
  enableHighAccuracy: true,
  // §2: capture stays sub-30s; give up on the fix well inside that.
  timeout: 10_000,
  // A recent cached fix is good enough for a task's location.
  maximumAge: 30_000,
};

/**
 * Reads one GPS fix. Resolves `{ ok: false }` (with the visible failure
 * message) on any error — it never rejects and never blocks the form.
 */
export function getCurrentFix(
  geo: GeoReader | undefined = browserGeo(),
): Promise<GeoResult> {
  return new Promise((resolve) => {
    if (geo === undefined) {
      // jsdom and old browsers expose no geolocation at all.
      resolve({ ok: false, message: GEO_UNAVAILABLE_MESSAGE });
      return;
    }
    geo.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          !Number.isFinite(accuracy)
        ) {
          resolve({ ok: false, message: GEO_UNAVAILABLE_MESSAGE });
          return;
        }
        resolve({
          ok: true,
          fix: { lat: latitude, lon: longitude, accuracyM: accuracy },
        });
      },
      () => resolve({ ok: false, message: GEO_UNAVAILABLE_MESSAGE }),
      GEO_OPTIONS,
    );
  });
}

/**
 * The visible readout for a fix (deliverable 1: coordinates as DOM text,
 * never a map). E.g. `GPS: 51.5074, -0.1278 ±12 m`.
 */
export function formatGeoFix(fix: GeoFix): string {
  return `GPS: ${fix.lat.toFixed(4)}, ${fix.lon.toFixed(4)} ±${Math.round(
    fix.accuracyM,
  )} m`;
}
