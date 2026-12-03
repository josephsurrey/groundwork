import type { GroundworkOverlayBounds } from "./data/types";
import { OVERLAY_SCALE_STEP } from "./data/types";

/**
 * Overlay geometry helpers (F-047 deliverable 4): the plain repositioning
 * controls' math, kept pure so the unit suite pins it without Leaflet or a
 * DOM (the bounds math is the part worth guarding — the render itself is
 * Leaflet's).
 */

/** The map view a set of bounds is read from (Leaflet's getBounds shape,
 * restated without the Leaflet import). */
export interface MapView {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * "Center on current view" (F-047 deliverable 4): the overlay's new bounds
 * are exactly the visible map view — the smallest usable way to put the
 * overlay roughly where the PM is looking before fine-tuning with the
 * scale step.
 */
export function boundsFromView(view: MapView): GroundworkOverlayBounds {
  return {
    south: view.south,
    west: view.west,
    north: view.north,
    east: view.east,
  };
}

/**
 * One scale step (F-047 deliverable 4): grow or shrink the bounds around
 * their center by OVERLAY_SCALE_STEP. Latitudes clamp to ±90 and the box
 * keeps its ordering (south < north, west < east) — clamping a half-span
 * never inverts it. Longitude clamping to ±180 is deliberately NOT applied:
 * the box may wrap wide on purpose, and the seam validator bounds the
 * stored values anyway.
 */
export function scaleBounds(
  bounds: GroundworkOverlayBounds,
  factor: number,
): GroundworkOverlayBounds {
  const centerLat = (bounds.north + bounds.south) / 2;
  const centerLon = (bounds.east + bounds.west) / 2;
  const halfLat = ((bounds.north - bounds.south) / 2) * factor;
  const halfLon = ((bounds.east - bounds.west) / 2) * factor;
  const north = Math.min(90, centerLat + halfLat);
  const south = Math.max(-90, centerLat - halfLat);
  return {
    south,
    north,
    west: centerLon - halfLon,
    east: centerLon + halfLon,
  };
}

/** One grow press (the + control). */
export function growBounds(
  bounds: GroundworkOverlayBounds,
): GroundworkOverlayBounds {
  return scaleBounds(bounds, OVERLAY_SCALE_STEP);
}

/** One shrink press (the − control). */
export function shrinkBounds(
  bounds: GroundworkOverlayBounds,
): GroundworkOverlayBounds {
  return scaleBounds(bounds, 1 / OVERLAY_SCALE_STEP);
}
