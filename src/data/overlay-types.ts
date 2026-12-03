/**
 * §7.6 overlay tracing types (F-047) — split out of types.ts (the 700-line
 * module budget, F-041) and re-exported through "./types" so every import
 * path keeps working. PDF overlay support is DEFERRED for M5 (dated
 * amendment in the design doc's amendment record): §7.6's "image/PDF" is
 * narrowed to image (png/jpg/webp); revisit if the village's map file is
 * PDF-only.
 */

/**
 * The image formats M5 accepts (F-047 deliverable 1). A non-image selection —
 * including .pdf — is refused with OVERLAY_MIME_MESSAGE (deliverable 6).
 */
export const OVERLAY_MIME_ALLOWLIST: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];

/**
 * The image-only refusal (F-047 deliverable 6): the visible text both the
 * screen guard and the seam validators cite. It names image-only support
 * and the PDF deferral so the PM knows why the file was rejected.
 */
export const OVERLAY_MIME_MESSAGE =
  "Overlays support PNG, JPEG, or WebP images only (PDF is not supported yet)";

/**
 * The overlay's starting opacity when an upload does not name one — visible
 * enough to trace against, transparent enough to read the basemap.
 */
export const OVERLAY_DEFAULT_OPACITY = 0.7;

/**
 * Trace mode (F-047 deliverable 3): the fixed, clearly-readable opacity the
 * overlay renders at while the PM draws zone boundaries over it. A constant,
 * not the slider value: trace mode must stay usable even if the slider sits
 * near 0.
 */
export const OVERLAY_TRACING_OPACITY = 0.85;

/**
 * Repositioning step (F-047 deliverable 4): each grow/shrink press scales
 * the overlay's bounds around its center by this factor — plain controls,
 * no free-form pixel manipulation.
 */
export const OVERLAY_SCALE_STEP = 1.25;

/**
 * A rectangular geographic extent, as Leaflet's fitBounds/imageOverlay
 * consume it (latitudes south→north, longitudes west→east).
 */
export interface GroundworkOverlayBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

/**
 * A village's map overlay (F-047, §7.6): the PM's marked-up map image
 * rendered over the satellite basemap. One active overlay per village is
 * enough for M5 (smallest change) — uploading replaces the previous one.
 * imageRef is provider-shaped exactly like task photoRefs: a data URL on
 * the stub, a storage path on Supabase.
 */
export interface GroundworkMapOverlay {
  id: string;
  villageKey: string;
  /** Provider-shaped image reference (see the photoRefs precedent, F-007). */
  imageRef: string;
  mime: string;
  filename: string;
  bounds: GroundworkOverlayBounds;
  /** 0–1; persisted so a reload restores it (F-047 deliverable 2). */
  opacity: number;
  /** Persisted visibility toggle (F-047 deliverable 2). */
  visible: boolean;
  /** Email identity key of the PM who uploaded (§7.6 attribution). */
  uploadedBy: string;
  /** ISO timestamp of upload. */
  uploadedAt: string;
  /** Last edit's actor/timestamp (opacity/visibility/bounds changes). */
  editedBy?: string;
  editedAt?: string;
}

/**
 * Input for uploadOverlay (F-047 deliverable 1). Bytes are read on-device
 * at file-select time (the F-009 pattern); bounds default to the current
 * map view, opacity to OVERLAY_DEFAULT_OPACITY.
 */
export interface GroundworkNewOverlay {
  bytes: Uint8Array;
  filename: string;
  mime: string;
  bounds?: GroundworkOverlayBounds;
  opacity?: number;
}

/**
 * Input for updateOverlay (F-047 deliverables 2/4): bounds, opacity and/or
 * visibility. The image itself is immutable — correcting the map file means
 * uploading a new overlay (correct-forward, §7.17).
 */
export interface GroundworkOverlayUpdate {
  bounds?: GroundworkOverlayBounds;
  opacity?: number;
  visible?: boolean;
}

export type GroundworkUploadOverlayResult =
  | { ok: true; overlay: GroundworkMapOverlay }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkUpdateOverlayResult =
  | { ok: true; overlay: GroundworkMapOverlay }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "not-found" | "unavailable";
      message: string;
    };

/** The village's active overlay; `overlay: null` when none was uploaded. */
export type GroundworkGetOverlayResult =
  | { ok: true; overlay: GroundworkMapOverlay | null }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/**
 * §7.6 map overlays on the data seam (F-047): PM-gated upload/update;
 * signed-in reads. Overlays stay online-managed (§7.9 enumerates the offline
 * ops — task creation, photos, status changes — and overlay CRUD is not one
 * of them, the F-045 zones precedent), so offline attempts are refused up
 * front and nothing overlay-related rides the outbox.
 */
export interface GroundworkOverlays {
  /** The village's active overlay; null when none was uploaded yet. */
  getOverlay(): Promise<GroundworkGetOverlayResult>;
  /** PM-only: upload a new overlay image (replaces any existing one). */
  uploadOverlay(input: GroundworkNewOverlay): Promise<GroundworkUploadOverlayResult>;
  /** PM-only: adjust bounds, opacity and/or visibility. */
  updateOverlay(
    id: string,
    update: GroundworkOverlayUpdate,
  ): Promise<GroundworkUpdateOverlayResult>;
}
