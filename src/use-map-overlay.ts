import { useEffect } from "react";
import L from "leaflet";
import type { GroundworkMapOverlay } from "./data/types";
import { OVERLAY_TRACING_OPACITY } from "./data/types";

/**
 * The custom Leaflet pane the overlay image renders in: ABOVE the tile
 * basemap (tilePane z 200), BELOW the zone shapes (overlayPane z 400) —
 * the PM traces zone boundaries over the marked-up map and every drawn
 * shape stays visible on top. The pane is created once per map.
 */
export const OVERLAY_IMAGE_PANE = "overlay-image";

/**
 * Renders the village's map overlay image on the Leaflet map (F-047
 * deliverable 1): an L.imageOverlay over the basemap, positioned by the
 * record's bounds. Trace mode (deliverable 3) renders the image at the
 * fixed tracing opacity so the PM can draw over it; the normal mode uses
 * the record's persisted opacity. A hidden overlay is removed from the
 * map entirely. The layer is recreated when the record or trace mode
 * changes — non-interactive, so taps always reach the map (the F-046
 * tap-driven draw flow never loses input to the image).
 */
export function useMapImageOverlay(
  mapRef: { current: L.Map | null },
  overlay: GroundworkMapOverlay | null,
  traceMode: boolean,
): void {
  useEffect(() => {
    const map = mapRef.current;
    if (map === null) return;
    // Leaflet's getPane returns undefined (not null) for a missing pane —
    // falsy check so the pane is always created before first use.
    if (!map.getPane(OVERLAY_IMAGE_PANE)) {
      map.createPane(OVERLAY_IMAGE_PANE).style.zIndex = "300";
    }
    if (overlay === null || !overlay.visible) return;
    const layer = L.imageOverlay(
      overlay.imageRef,
      [
        [overlay.bounds.south, overlay.bounds.west],
        [overlay.bounds.north, overlay.bounds.east],
      ],
      {
        pane: OVERLAY_IMAGE_PANE,
        opacity: traceMode ? OVERLAY_TRACING_OPACITY : overlay.opacity,
        interactive: false,
      },
    ).addTo(map);
    return () => {
      map.removeLayer(layer);
    };
  }, [mapRef, overlay, traceMode]);
}
