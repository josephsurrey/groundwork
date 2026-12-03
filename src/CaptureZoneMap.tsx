import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { GroundworkZone, GroundworkZonePoint } from "./data/types";
import { resolveZoneAtPoint } from "./zone-resolve";

interface CaptureZoneMapProps {
  /** The active zones to draw (list/served-from-cache list). */
  zones: GroundworkZone[];
  /** Called with the resolved zone (or null when the tap matches nothing). */
  onResolve(zone: GroundworkZone | null): void;
}

/**
 * The capture screen's map affordance (F-048, §7.6 "tapping the map"):
 * a small schematic map — the village's zones drawn as outlines and villa
 * pins, with NO basemap tiles. Tile-free is deliberate: capture must stay
 * light and work offline (deliverable 5), the zone geometry itself is what
 * a tap resolves against, and no tile traffic can fail in the field or the
 * E2E harness (the F-046 tile-failure precedent, avoided here instead of
 * recovered). A tap resolves through the pure resolver in zone-resolve.ts:
 * point-in-polygon selects the containing zone, a tap within the villa-pin
 * threshold selects the villa, anything else reports no match.
 */
export default function CaptureZoneMap({ zones, onResolve }: CaptureZoneMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  /** Latest resolve handler (Leaflet keeps one click subscription). */
  const resolveRef = useRef<(point: GroundworkZonePoint) => void>(() => {});

  // Map init (once per mount): canvas + click wiring, no tile layer.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null || mapRef.current !== null) return;
    const map = L.map(container, {
      attributionControl: false,
    });
    map.on("click", (event: L.LeafletMouseEvent) => {
      resolveRef.current({ lat: event.latlng.lat, lon: event.latlng.lng });
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  // Fit the view to the zones (re-fitted when the list arrives from the
  // seam or the cache); a tap-anywhere map when there are no zones yet.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || zones.length === 0) return;
    const lats = zones.flatMap((zone) => zone.points.map((p) => p.lat));
    const lons = zones.flatMap((zone) => zone.points.map((p) => p.lon));
    map.fitBounds(
      [
        [Math.min(...lats), Math.min(...lons)],
        [Math.max(...lats), Math.max(...lons)],
      ],
      { padding: [20, 20] },
    );
  }, [zones]);

  // Redraw the zone shapes: outlines for zones, pins for villas —
  // non-interactive so taps always reach the map (the MapScreen pattern).
  useEffect(() => {
    const map = mapRef.current;
    if (map === null) return;
    if (layerRef.current === null) {
      layerRef.current = L.layerGroup().addTo(map);
    }
    const layer = layerRef.current;
    layer.clearLayers();
    const toLatLngs = (points: GroundworkZonePoint[]): L.LatLngExpression[] =>
      points.map((point) => [point.lat, point.lon]);
    for (const zone of zones) {
      if (zone.points.length === 0) continue;
      if (zone.kind === "zone") {
        L.polygon(toLatLngs(zone.points), {
          color: "#ffd166",
          weight: 2,
          interactive: false,
        }).addTo(layer);
      } else {
        L.circleMarker(toLatLngs(zone.points)[0], {
          color: "#ffd166",
          radius: 8,
          interactive: false,
        }).addTo(layer);
      }
    }
  }, [zones]);

  // Map taps resolve through the pure resolver (re-armed every render so
  // the closure is never stale — the MapScreen pattern).
  useEffect(() => {
    resolveRef.current = (point: GroundworkZonePoint) => {
      onResolve(resolveZoneAtPoint(point, zones));
    };
  });

  return (
    <div
      ref={containerRef}
      data-testid="capture-zone-map"
      aria-label="Zone map — tap to pick the zone"
      style={{ height: "240px" }}
    />
  );
}
