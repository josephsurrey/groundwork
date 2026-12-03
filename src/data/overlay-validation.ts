import type {
  GroundworkNewOverlay,
  GroundworkOverlayBounds,
  GroundworkOverlayUpdate,
} from "./types";
import { OVERLAY_MIME_ALLOWLIST, OVERLAY_MIME_MESSAGE } from "./types";

/**
 * The upload input a validated upload always carries: opacity is defaulted
 * (OVERLAY_DEFAULT_OPACITY) so adapters never see an undefined one.
 */
export interface ValidatedNewOverlay {
  bytes: Uint8Array;
  filename: string;
  mime: string;
  bounds?: GroundworkOverlayBounds;
  opacity: number;
}

/**
 * Validates overlay upload input (F-047): an image on the allowlist (a
 * non-image — including .pdf — is refused with the image-only message,
 * deliverable 6), non-empty bytes, an opacity in 0–1, and sane bounds.
 * Refusal messages are field copy: short, plain, glove-friendly (design
 * doc §11) — the same policy as validateNewZone.
 */
export function validateNewOverlay(
  input: GroundworkNewOverlay,
): { ok: true; value: ValidatedNewOverlay } | { ok: false; message: string } {
  if (!OVERLAY_MIME_ALLOWLIST.includes(input.mime)) {
    return { ok: false, message: OVERLAY_MIME_MESSAGE };
  }
  if (input.bytes.length === 0) {
    return { ok: false, message: "The map image could not be read" };
  }
  if (input.filename.trim().length === 0) {
    return { ok: false, message: "The map image has no name" };
  }
  const opacity = input.opacity ?? 0.7;
  const opacityCheck = validateOpacity(opacity);
  if (!opacityCheck.ok) return opacityCheck;
  if (input.bounds !== undefined) {
    const boundsCheck = validateBounds(input.bounds);
    if (!boundsCheck.ok) return boundsCheck;
  }
  return {
    ok: true,
    value: {
      bytes: input.bytes,
      filename: input.filename.trim(),
      mime: input.mime,
      ...(input.bounds === undefined ? {} : { bounds: input.bounds }),
      opacity,
    },
  };
}

/**
 * Validates an overlay edit (F-047 deliverables 2/4): every provided field
 * must be valid, and an empty edit is refused.
 */
export function validateOverlayUpdate(
  update: GroundworkOverlayUpdate,
): { ok: true; value: GroundworkOverlayUpdate } | { ok: false; message: string } {
  let bounds: GroundworkOverlayBounds | undefined;
  if (update.bounds !== undefined) {
    const boundsCheck = validateBounds(update.bounds);
    if (!boundsCheck.ok) return boundsCheck;
    bounds = update.bounds;
  }
  const opacity = update.opacity;
  if (opacity !== undefined) {
    const opacityCheck = validateOpacity(opacity);
    if (!opacityCheck.ok) return opacityCheck;
  }
  if (update.visible !== undefined && typeof update.visible !== "boolean") {
    return { ok: false, message: "The overlay visibility toggle is on or off" };
  }
  if (bounds === undefined && opacity === undefined && update.visible === undefined) {
    return { ok: false, message: "Nothing to change" };
  }
  return {
    ok: true,
    value: {
      ...(bounds === undefined ? {} : { bounds }),
      ...(opacity === undefined ? {} : { opacity }),
      ...(update.visible === undefined ? {} : { visible: update.visible }),
    },
  };
}

/** The slider's domain (F-047 deliverable 2): 0 (invisible) to 1 (opaque). */
export function validateOpacity(
  opacity: number,
): { ok: true; value: number } | { ok: false; message: string } {
  if (
    typeof opacity !== "number" ||
    !Number.isFinite(opacity) ||
    opacity < 0 ||
    opacity > 1
  ) {
    return { ok: false, message: "Opacity must be between 0 and 100%" };
  }
  return { ok: true, value: opacity };
}

/**
 * Sane bounds (F-047 deliverable 4): finite, in range, and ordered
 * south < north / west < east. Crossing the antimeridian is out of scope —
 * the village's map never spans it, and the reposition controls keep the
 * box ordered.
 */
export function validateBounds(
  bounds: GroundworkOverlayBounds,
): { ok: true; value: GroundworkOverlayBounds } | { ok: false; message: string } {
  const { south, west, north, east } = bounds;
  const finite =
    typeof south === "number" &&
    typeof west === "number" &&
    typeof north === "number" &&
    typeof east === "number" &&
    Number.isFinite(south) &&
    Number.isFinite(west) &&
    Number.isFinite(north) &&
    Number.isFinite(east);
  if (!finite) {
    return { ok: false, message: "The overlay position is not a usable area" };
  }
  if (south < -90 || south > 90 || north < -90 || north > 90) {
    return { ok: false, message: "The overlay position is outside the map" };
  }
  if (west < -180 || west > 180 || east < -180 || east > 180) {
    return { ok: false, message: "The overlay position is outside the map" };
  }
  if (south >= north || west >= east) {
    return { ok: false, message: "The overlay position needs an area, not a line" };
  }
  return { ok: true, value: { south, west, north, east } };
}
