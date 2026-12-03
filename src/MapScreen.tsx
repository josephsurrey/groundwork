import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { data } from "./data";
import { ZONE_POLYGON_MIN_POINTS } from "./data/zone-validation";
import {
  OVERLAY_MIME_ALLOWLIST,
  OVERLAY_MIME_MESSAGE,
} from "./data/types";
import MapOverlayControls from "./MapOverlayControls";
import { useMapImageOverlay } from "./use-map-overlay";
import {
  buildInstructions,
  copyPoints,
  pointsEqual,
  VIEW_MODE,
} from "./map-mode";
import type { MapMode } from "./map-mode";
import type {
  GroundworkMapOverlay,
  GroundworkOverlayBounds,
  GroundworkOverlayUpdate,
  GroundworkOverlays,
  GroundworkSession,
  GroundworkZone,
  GroundworkZonePoint,
  GroundworkZones,
} from "./data/types";
import MapOverlayControls from "./MapOverlayControls";
import { useMapImageOverlay } from "./use-map-overlay";

interface MapScreenProps {
  session: GroundworkSession;
  /** Injectable for tests; defaults to the app's data layer. */
  zones?: GroundworkZones;
  /** Injectable for tests; defaults to the app's data layer (F-047). */
  overlays?: GroundworkOverlays;
}

/**
 * Satellite basemap (F-046, §7.6/§11): Esri World Imagery — a free tier with
 * no API key (§5/§6 constraints; secret-scan enforces no committed keys).
 * The tile provider is the builder's §11 latitude; recorded in the build
 * report.
 */
const TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";

/**
 * Tile-provider attribution is a license requirement, not decoration, so it
 * renders in OUR DOM (not a Leaflet-internal control): present even when the
 * tile layer never loads, and DOM-assertable per the text-only rule.
 */
const MAP_ATTRIBUTION =
  "Map imagery © Esri — Source: Esri, Maxar, Earthstar Geographics";

/** Fallback state text (deliverable 3) — informative, non-blocking. */
export const TILE_FALLBACK_TEXT =
  "Map tiles unavailable — working without imagery";

/** Village-scale default view; drawing works regardless of the imagery. */
const MAP_CENTER: GroundworkZonePoint = { lat: -37.8136, lon: 144.9631 };
const MAP_ZOOM = 17;

/**
 * Drawing/editing mode (deliverable 2): a small state machine whose every
 * state is DOM-assertable — the type, its helpers, and the instructions
 * copy live in map-mode.ts (the 700-line module budget, F-041).
 */

/** Result shape runSave normalizes the seam's discriminated unions to. */
interface SaveOutcome {
  ok: boolean;
  message?: string;
}

/**
 * Map screen (F-046, §7.6): satellite basemap with zone/villa drawing and
 * editing, PM-gated (F-045 seam — the seam enforces the role; this screen
 * only hides controls non-PMs may not use, the F-003 nav-gating precedent).
 * A DOM zone list (name + kind) sits beside the canvas so every state is
 * assertable without pixels. Tile failures degrade to an informative,
 * non-blocking fallback (deliverable 3); drawing works on the un-tiled
 * canvas. All CRUD runs through the seam online (zones are online-managed
 * per F-045) — there is deliberately no offline path here.
 *
 * F-047 adds the PM's marked-up map OVERLAY: image upload over the
 * basemap, persisted opacity + visibility, trace mode, and plain
 * repositioning. Non-PMs see the overlay (and its info line) but no
 * controls.
 */
export default function MapScreen({
  session,
  zones = data.zones,
  overlays = data.overlays,
}: MapScreenProps) {
  const isPM = session.user.role === "property-manager";
  const [zonesList, setZonesList] = useState<GroundworkZone[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<MapMode>(VIEW_MODE);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [overlay, setOverlay] = useState<GroundworkMapOverlay | null>(null);
  const [traceMode, setTraceMode] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.LayerGroup | null>(null);
  /** Latest map-click handler (Leaflet keeps one subscription; the ref
   * avoids re-subscribing on every mode change). */
  const mapClickRef = useRef<(point: GroundworkZonePoint) => void>(() => {});

  /** One load = one listActiveZones call through the seam. */
  const fetchZones = useCallback(async (): Promise<GroundworkZone[] | string> => {
    const result = await zones.listActiveZones();
    return result.ok ? result.zones : result.message;
  }, [zones]);

  const applyZones = useCallback((outcome: GroundworkZone[] | string) => {
    if (typeof outcome === "string") {
      setZonesList(null);
      setLoadError(outcome);
      return;
    }
    setLoadError(null);
    setZonesList(outcome);
  }, []);

  const loadZones = useCallback(async () => {
    applyZones(await fetchZones());
  }, [fetchZones, applyZones]);

  useEffect(() => {
    let active = true;
    void fetchZones().then((outcome) => {
      if (active) applyZones(outcome);
    });
    return () => {
      active = false;
    };
  }, [fetchZones, applyZones]);

  // The village's overlay: one signed-in read per mount (F-047). Every
  // role loads it — non-PMs see the overlay too (AC 4).
  useEffect(() => {
    let active = true;
    void overlays.getOverlay().then((result) => {
      if (!active) return;
      if (result.ok) {
        setOverlay(result.overlay);
      } else {
        setActionError(result.message);
      }
    });
    return () => {
      active = false;
    };
  }, [overlays]);

  // Map init (once per mount): canvas + tile layer with failure tracking.
  // The attribution control is off — attribution renders in our own DOM.
  useEffect(() => {
    const container = mapContainerRef.current;
    if (container === null || mapRef.current !== null) return;
    const map = L.map(container, {
      attributionControl: false,
      center: [MAP_CENTER.lat, MAP_CENTER.lon],
      zoom: MAP_ZOOM,
    });
    const tiles = L.tileLayer(TILE_URL, { maxZoom: 19 });
    tiles.on("tileerror", () => {
      setTilesFailed(true);
    });
    tiles.on("tileload", () => {
      setTilesFailed(false);
    });
    tiles.addTo(map);
    map.on("click", (event: L.LeafletMouseEvent) => {
      mapClickRef.current({ lat: event.latlng.lat, lon: event.latlng.lng });
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
    };
  }, []);

  // The overlay image layer (F-047): rendered above the basemap, below the
  // zone shapes, at the persisted (or tracing) opacity.
  useMapImageOverlay(mapRef, overlay, traceMode);

  // Map taps feed the current mode (tap-to-add points, place a pin, move an
  // armed vertex). Re-armed every render so the closure is never stale.
  useEffect(() => {
    mapClickRef.current = (point: GroundworkZonePoint) => {
      setMode((current) => {
        if (current.kind === "draw-zone" && !current.naming) {
          return { ...current, points: [...current.points, point] };
        }
        if (current.kind === "place-villa" && !current.naming) {
          return { ...current, point };
        }
        if (current.kind === "edit-zone" && current.moveIndex !== null) {
          const points = current.points.map((vertex, index) =>
            index === current.moveIndex ? point : vertex,
          );
          return { ...current, points, moveIndex: null };
        }
        return current;
      });
    };
  });

  // Canvas overlay redraw: active zones plus the in-progress shape, kept in
  // one layer group so view/draw/edit transitions clean up after themselves.
  useEffect(() => {
    const map = mapRef.current;
    if (map === null) return;
    if (overlayRef.current === null) {
      overlayRef.current = L.layerGroup().addTo(map);
    }
    const overlay = overlayRef.current;
    overlay.clearLayers();
    const toLatLngs = (points: GroundworkZonePoint[]): L.LatLngExpression[] =>
      points.map((point) => [point.lat, point.lon]);
    for (const zone of zonesList ?? []) {
      if (zone.points.length === 0) continue;
      // Non-interactive shapes: taps must always reach the map itself
      // (the draw flow is tap-driven, and drawn zones never swallow taps).
      if (zone.kind === "zone") {
        L.polygon(toLatLngs(zone.points), {
          color: "#ffd166",
          weight: 2,
          interactive: false,
        }).addTo(overlay);
      } else {
        L.circleMarker(toLatLngs(zone.points)[0], {
          color: "#ffd166",
          radius: 8,
          interactive: false,
        }).addTo(overlay);
      }
    }
    if (mode.kind === "draw-zone" && mode.points.length > 0) {
      L.polyline(toLatLngs(mode.points), {
        color: "#ffffff",
        interactive: false,
      }).addTo(overlay);
    }
    if (mode.kind === "place-villa" && mode.point !== null) {
      L.circleMarker([mode.point.lat, mode.point.lon], {
        color: "#ffffff",
        radius: 8,
        interactive: false,
      }).addTo(overlay);
    }
    if (mode.kind === "edit-zone" && mode.points.length > 0) {
      L.polyline(toLatLngs(mode.points), {
        color: "#ffffff",
        interactive: false,
      }).addTo(overlay);
    }
  }, [mode, zonesList]);

  function startDrawZone() {
    setActionError(null);
    setConfirmation(null);
    setMode({ kind: "draw-zone", points: [], naming: false, name: "" });
  }

  function startPlaceVilla() {
    setActionError(null);
    setConfirmation(null);
    setMode({ kind: "place-villa", point: null, naming: false, name: "" });
  }

  function startEditZone(zone: GroundworkZone) {
    setActionError(null);
    setConfirmation(null);
    setMode({
      kind: "edit-zone",
      id: zone.id,
      name: zone.name,
      initialName: zone.name,
      points: copyPoints(zone.points),
      initialPoints: copyPoints(zone.points),
      moveIndex: null,
    });
  }

  function cancelMode() {
    setMode(VIEW_MODE);
    setActionError(null);
  }

  async function runSave(
    action: () => Promise<SaveOutcome>,
    confirmationText: string,
  ) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setActionError(result.message ?? "Something went wrong");
        return;
      }
      setConfirmation(confirmationText);
      setMode(VIEW_MODE);
      await loadZones();
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNew() {
    if (mode.kind === "draw-zone") {
      const name = mode.name.trim();
      const points = copyPoints(mode.points);
      await runSave(
        async () => {
          const result = await zones.createZone({
            kind: "zone",
            name,
            points,
          });
          return result.ok ? { ok: true } : { ok: false, message: result.message };
        },
        "Zone saved",
      );
      return;
    }
    if (mode.kind === "place-villa" && mode.point !== null) {
      const name = mode.name.trim();
      const point = mode.point;
      await runSave(
        async () => {
          const result = await zones.createZone({
            kind: "villa",
            name,
            points: copyPoints([point]),
          });
          return result.ok ? { ok: true } : { ok: false, message: result.message };
        },
        "Villa saved",
      );
    }
  }

  async function handleSaveEdit() {
    if (mode.kind !== "edit-zone") return;
    const name = mode.name.trim();
    const nameChanged = name !== mode.initialName;
    const pointsChanged = !pointsEqual(mode.points, mode.initialPoints);
    const id = mode.id;
    const points = copyPoints(mode.points);
    await runSave(
      async () => {
        const result = await zones.updateZone(id, {
          ...(nameChanged ? { name } : {}),
          ...(pointsChanged ? { points } : {}),
        });
        return result.ok ? { ok: true } : { ok: false, message: result.message };
      },
      "Zone updated",
    );
  }

  async function handleRetire(zone: GroundworkZone) {
    if (busy) return;
    setActionError(null);
    setBusy(true);
    try {
      const result = await zones.retireZone(zone.id);
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setConfirmation(`${zone.name} retired`);
      await loadZones();
    } finally {
      setBusy(false);
    }
  }

  /**
   * The current map view as overlay bounds — the upload's starting
   * position and the "center on current view" control's input (F-047
   * deliverable 4). Null when the map is not up (guarded in tests).
   */
  function readView(): GroundworkOverlayBounds | null {
    const map = mapRef.current;
    const view = map?.getBounds?.();
    if (view === undefined) return null;
    return {
      south: view.getSouth(),
      west: view.getWest(),
      north: view.getNorth(),
      east: view.getEast(),
    };
  }

  /** The screen-level file-type guard (F-047 deliverable 6): a non-image
   * selection — including .pdf — is refused with the image-only message
   * before any bytes are read. */
  async function handleOverlayUpload(file: File) {
    if (busy) return;
    setActionError(null);
    setConfirmation(null);
    if (!OVERLAY_MIME_ALLOWLIST.includes(file.type)) {
      setActionError(OVERLAY_MIME_MESSAGE);
      return;
    }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const bounds = readView() ?? undefined;
      const result = await overlays.uploadOverlay({
        bytes,
        filename: file.name,
        mime: file.type,
        ...(bounds === null ? {} : { bounds }),
      });
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setOverlay(result.overlay);
      setConfirmation("Map overlay uploaded");
    } finally {
      setBusy(false);
    }
  }

  /** Bounds/opacity/visibility edits (F-047 deliverables 2/4). Unlike
   * runSave, an overlay edit never leaves the current draw mode — the PM
   * adjusts the overlay while tracing (AC 3). */
  async function updateOverlayRecord(update: GroundworkOverlayUpdate) {
    if (busy || overlay === null) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await overlays.updateOverlay(overlay.id, update);
      if (!result.ok) {
        setActionError(result.message);
        return;
      }
      setOverlay(result.overlay);
    } finally {
      setBusy(false);
    }
  }

  const namingMode: MapMode | null =
    (mode.kind === "draw-zone" || mode.kind === "place-villa") && mode.naming
      ? mode
      : null;

  const canFinishDrawing =
    mode.kind === "draw-zone" &&
    mode.points.length >= ZONE_POLYGON_MIN_POINTS;

  const canSaveNew =
    (mode.kind === "draw-zone" &&
      mode.name.trim().length > 0 &&
      mode.points.length >= ZONE_POLYGON_MIN_POINTS) ||
    (mode.kind === "place-villa" &&
      mode.name.trim().length > 0 &&
      mode.point !== null);

  const editDirty =
    mode.kind === "edit-zone" &&
    (mode.name.trim() !== mode.initialName ||
      !pointsEqual(mode.points, mode.initialPoints));

  const instructions = buildInstructions(mode, isPM, traceMode);

  return (
    <section data-testid="map-screen" aria-labelledby="map-heading">
      <h1 id="map-heading">Map</h1>
      {loadError !== null ? (
        <p role="alert" data-testid="map-error">
          {loadError}
        </p>
      ) : null}
      {actionError !== null ? (
        <p role="alert" data-testid="map-action-error">
          {actionError}
        </p>
      ) : null}
      {confirmation !== null ? (
        <p role="status" data-testid="map-confirmation">
          {confirmation}
        </p>
      ) : null}
      {tilesFailed ? (
        <p role="status" data-testid="map-tile-fallback">
          {TILE_FALLBACK_TEXT}
        </p>
      ) : null}
      <div
        ref={mapContainerRef}
        data-testid="map-canvas"
        role="application"
        aria-label="Village map canvas"
      />
      {/* Tile-provider attribution: a license requirement, always in DOM. */}
      <p data-testid="map-attribution">{MAP_ATTRIBUTION}</p>
      {overlay !== null ? (
        <p data-testid="overlay-info">
          Overlay: {overlay.filename} —{" "}
          {traceMode
            ? "tracing opacity"
            : `${Math.round(overlay.opacity * 100)}% opacity`}
          , {overlay.visible ? "visible" : "hidden"} (S{" "}
          {overlay.bounds.south.toFixed(5)} W {overlay.bounds.west.toFixed(5)})
        </p>
      ) : null}
      <p data-testid="map-instructions" aria-live="polite">
        {instructions}
      </p>
      {isPM && mode.kind === "view" ? (
        <p data-testid="map-draw-controls">
          <button type="button" onClick={startDrawZone} disabled={busy}>
            Draw zone
          </button>
          <button type="button" onClick={startPlaceVilla} disabled={busy}>
            Place villa
          </button>
        </p>
      ) : null}
      {/* PM-only overlay controls (F-047): upload, opacity, visibility,
       * trace mode, repositioning. Non-PMs see the overlay on the map but
       * never this panel (AC 4). Draw buttons stay available while trace
       * mode is on (AC 3). */}
      {isPM ? (
        <MapOverlayControls
          overlay={overlay}
          traceMode={traceMode}
          busy={busy}
          onUpload={(file) => void handleOverlayUpload(file)}
          onOpacity={(opacity) => void updateOverlayRecord({ opacity })}
          onVisible={(visible) => void updateOverlayRecord({ visible })}
          onTrace={setTraceMode}
          onBounds={(bounds) => void updateOverlayRecord({ bounds })}
          readView={readView}
        />
      ) : null}
      {mode.kind === "draw-zone" && !mode.naming ? (
        <p data-testid="map-draw-progress">
          <span data-testid="map-point-count">{mode.points.length}</span>
          <button
            type="button"
            data-testid="map-finish-draw"
            onClick={() => setMode({ ...mode, naming: true })}
            disabled={!canFinishDrawing || busy}
          >
            Finish drawing
          </button>
          <button type="button" onClick={cancelMode} disabled={busy}>
            Cancel
          </button>
        </p>
      ) : null}
      {mode.kind === "place-villa" && !mode.naming ? (
        <p data-testid="map-villa-progress">
          <button
            type="button"
            data-testid="map-finish-villa"
            onClick={() => setMode({ ...mode, naming: true })}
            disabled={mode.point === null || busy}
          >
            Finish pin
          </button>
          <button type="button" onClick={cancelMode} disabled={busy}>
            Cancel
          </button>
        </p>
      ) : null}
      {namingMode !== null ? (
        <fieldset data-testid="map-name-form">
          <legend>Name the new area</legend>
          <label htmlFor="map-name-input">Name</label>
          <input
            id="map-name-input"
            data-testid="map-name-input"
            value={namingMode.name}
            onChange={(event) =>
              setMode({ ...namingMode, name: event.target.value })
            }
          />
          <button
            type="button"
            data-testid="map-save-new"
            onClick={handleSaveNew}
            disabled={!canSaveNew || busy}
          >
            {namingMode.kind === "place-villa" ? "Save villa" : "Save zone"}
          </button>
          <button type="button" onClick={cancelMode} disabled={busy}>
            Cancel
          </button>
        </fieldset>
      ) : null}
      {mode.kind === "edit-zone" ? (
        <fieldset data-testid="map-edit-form">
          <legend>Edit zone</legend>
          <label htmlFor="map-edit-name-input">Name</label>
          <input
            id="map-edit-name-input"
            data-testid="map-edit-name-input"
            value={mode.name}
            onChange={(event) => setMode({ ...mode, name: event.target.value })}
          />
          <p data-testid="map-vertex-list">
            {mode.points.map((_vertex, index) => (
              <button
                type="button"
                key={index}
                data-testid={`map-move-vertex-${index + 1}`}
                onClick={() => setMode({ ...mode, moveIndex: index })}
                disabled={busy}
              >
                Move vertex {index + 1}
              </button>
            ))}
          </p>
          <button
            type="button"
            data-testid="map-save-edit"
            onClick={handleSaveEdit}
            disabled={!editDirty || busy}
          >
            Save changes
          </button>
          <button type="button" onClick={cancelMode} disabled={busy}>
            Cancel
          </button>
        </fieldset>
      ) : null}
      <h2 data-testid="zone-list-heading">Zones and villas</h2>
      {zonesList === null && loadError === null ? (
        <p data-testid="zone-list-loading">Loading zones…</p>
      ) : null}
      {zonesList !== null && zonesList.length === 0 ? (
        <p data-testid="zone-list-empty">No zones drawn yet.</p>
      ) : null}
      <ul data-testid="zone-list">
        {(zonesList ?? []).map((zone) => (
          <li key={zone.id} data-testid={`zone-row-${zone.id}`}>
            <h3>{zone.name}</h3>
            <p>Kind: {zone.kind}</p>
            {isPM ? (
              <p>
                <button
                  type="button"
                  data-testid={`map-edit-${zone.id}`}
                  onClick={() => startEditZone(zone)}
                  disabled={busy}
                >
                  Edit
                </button>
                <button
                  type="button"
                  data-testid={`map-retire-${zone.id}`}
                  onClick={() => handleRetire(zone)}
                  disabled={busy}
                >
                  Retire
                </button>
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
