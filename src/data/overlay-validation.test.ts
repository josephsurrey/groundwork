import { describe, expect, it } from "vitest";
import {
  validateBounds,
  validateNewOverlay,
  validateOpacity,
  validateOverlayUpdate,
} from "./overlay-validation";
import { OVERLAY_MIME_MESSAGE } from "./overlay-types";

const PNG_BYTES = new Uint8Array([137, 80, 78, 71]);

describe("validateNewOverlay (F-047)", () => {
  it("accepts an allowlisted image with default opacity", () => {
    const result = validateNewOverlay({
      bytes: PNG_BYTES,
      filename: "village-map.png",
      mime: "image/png",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.opacity).toBe(0.7);
      expect(result.value.filename).toBe("village-map.png");
      expect(result.value.bounds).toBeUndefined();
    }
  });

  it("accepts every allowlisted mime (png/jpeg/webp)", () => {
    for (const mime of ["image/png", "image/jpeg", "image/webp"]) {
      const result = validateNewOverlay({
        bytes: PNG_BYTES,
        filename: "map",
        mime,
      });
      expect(result.ok).toBe(true);
    }
  });

  it("refuses a non-image with the image-only message (a .pdf selection, deliverable 6)", () => {
    const result = validateNewOverlay({
      bytes: PNG_BYTES,
      filename: "village-map.pdf",
      mime: "application/pdf",
    });
    expect(result).toEqual({ ok: false, message: OVERLAY_MIME_MESSAGE });
  });

  it("refuses empty bytes", () => {
    const result = validateNewOverlay({
      bytes: new Uint8Array(),
      filename: "map.png",
      mime: "image/png",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses an opacity outside 0–1", () => {
    const result = validateNewOverlay({
      bytes: PNG_BYTES,
      filename: "map.png",
      mime: "image/png",
      opacity: 1.5,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses inverted or degenerate bounds", () => {
    expect(
      validateNewOverlay({
        bytes: PNG_BYTES,
        filename: "map.png",
        mime: "image/png",
        bounds: { south: 10, west: 0, north: -10, east: 10 },
      }).ok,
    ).toBe(false);
    expect(
      validateNewOverlay({
        bytes: PNG_BYTES,
        filename: "map.png",
        mime: "image/png",
        bounds: { south: 0, west: 10, north: 10, east: 10 },
      }).ok,
    ).toBe(false);
  });

  it("accepts sane bounds verbatim", () => {
    const bounds = { south: -37.82, west: 144.96, north: -37.81, east: 144.97 };
    const result = validateNewOverlay({
      bytes: PNG_BYTES,
      filename: "map.jpg",
      mime: "image/jpeg",
      bounds,
      opacity: 0.5,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.bounds).toEqual(bounds);
  });
});

describe("validateOverlayUpdate (F-047)", () => {
  it("refuses an empty edit", () => {
    expect(validateOverlayUpdate({})).toEqual({
      ok: false,
      message: "Nothing to change",
    });
  });

  it("accepts opacity, visibility and bounds together", () => {
    const result = validateOverlayUpdate({
      opacity: 0.4,
      visible: false,
      bounds: { south: 1, west: 2, north: 3, east: 4 },
    });
    expect(result.ok).toBe(true);
  });

  it("refuses an opacity outside 0–1 and out-of-range bounds", () => {
    expect(validateOverlayUpdate({ opacity: -0.1 }).ok).toBe(false);
    expect(
      validateOverlayUpdate({
        bounds: { south: -95, west: 0, north: -10, east: 10 },
      }).ok,
    ).toBe(false);
  });
});

describe("primitives", () => {
  it("validateOpacity keeps 0 and 1 (fully hidden to fully opaque)", () => {
    expect(validateOpacity(0)).toEqual({ ok: true, value: 0 });
    expect(validateOpacity(1)).toEqual({ ok: true, value: 1 });
    expect(validateOpacity(Number.NaN).ok).toBe(false);
  });

  it("validateBounds refuses non-finite and unordered values", () => {
    expect(validateBounds({ south: 0, west: 0, north: 1, east: 1 }).ok).toBe(true);
    expect(
      validateBounds({ south: 0, west: 0, north: 0, east: 1 }).ok,
    ).toBe(false);
    expect(
      validateBounds({
        south: Number.POSITIVE_INFINITY,
        west: 0,
        north: 1,
        east: 1,
      }).ok,
    ).toBe(false);
  });
});
