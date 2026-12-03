import { normalizeIdentity } from "./task-validation";
import {
  validateBounds,
  validateNewOverlay,
  validateOverlayUpdate,
} from "./overlay-validation";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type {
  GroundworkGetOverlayResult,
  GroundworkMapOverlay,
  GroundworkNewOverlay,
  GroundworkOverlays,
  GroundworkOverlayBounds,
  GroundworkOverlayUpdate,
  GroundworkUpdateOverlayResult,
  GroundworkUploadOverlayResult,
  GroundworkUser,
  GroundworkNewTaskPhoto,
} from "./types";
import type { StubStorage } from "./stub";

/**
 * Namespaced localStorage key for the stub's persisted overlay (F-047 AC 1:
 * "reload restores it"). Holds the whole overlay record except the image
 * bytes — the data URL imageRef IS the bytes (the photo pattern, F-007),
 * so one JSON blob round-trips the record. Absent/empty = no overlay.
 */
export const STUB_OVERLAY_STORAGE_KEY = "groundwork.map.overlay.v1";

export interface StubOverlaysDeps {
  /** The signed-in caller, for attribution and PM gating (F-003). */
  currentUser(): GroundworkUser | null;
  /** The stub's injectable clock (same `now` the rest of the stub uses). */
  now(): string;
  /**
   * The stub's shared storage (window.localStorage when present). Overlays
   * persist through it so a reload restores the overlay + opacity (F-047
   * AC 1/2) — the same durability the stub's session and accounts have.
   * Absent (plain node) falls back to per-instance memory.
   */
  storage?: StubStorage;
}

/**
 * §7.6 map overlays on the stub provider (F-047): deterministic state with
 * the exact contract the Supabase adapter implements — PM-gated upload/
 * update, signed-in reads, village-scoped (§7.15), one active overlay per
 * village (upload replaces). Overlays stay online-managed (§7.9, the F-045
 * zones precedent); the stub has no network to be offline from, so no
 * outbox is involved. The image rides as a data URL (the photo pattern);
 * the record persists through the stub storage so a reload restores it.
 */
export function createStubOverlays(deps: StubOverlaysDeps): GroundworkOverlays {
  const { currentUser, now, storage } = deps;

  /** The single active overlay; null until a PM uploads one. */
  let overlay: GroundworkMapOverlay | null = readStored();

  /** In-memory sequence so ids stay unique even within one millisecond
   * (the stub zones' zoneSequence pattern). */
  let overlaySequence = 0;

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const notManager = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

/** Full-shape guard for the persisted record (F-047): the seam validators'
 * rules, applied on read. Unordered/out-of-range bounds, a non-0–1 opacity,
 * or a missing field all mean the stored record is not a usable overlay. */
function isOverlayShape(value: unknown): value is GroundworkMapOverlay {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  const b = o.bounds;
  return (
    typeof o.id === "string" &&
    typeof o.villageKey === "string" &&
    typeof o.imageRef === "string" &&
    typeof o.mime === "string" &&
    typeof o.filename === "string" &&
    b !== null &&
    typeof b === "object" &&
    validateBounds(b as GroundworkOverlayBounds).ok &&
    typeof o.opacity === "number" &&
    Number.isFinite(o.opacity) &&
    o.opacity >= 0 &&
    o.opacity <= 1 &&
    typeof o.visible === "boolean" &&
    typeof o.uploadedBy === "string" &&
    typeof o.uploadedAt === "string"
  );
}

  /** Persisted shape: the record round-trips as one JSON blob. A parseable
   * but field-missing record (probe P1, 2026-12-03) flows into the map
   * screen's render and crashes it (toFixed on a missing bound) — so the
   * full shape is guarded: anything not a complete, sane overlay is
   * corrupted, same as unparseable JSON. */
  function readStored(): GroundworkMapOverlay | null {
    if (storage === undefined) return null;
    const raw = storage.getItem(STUB_OVERLAY_STORAGE_KEY);
    if (raw === null || raw.length === 0) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return isOverlayShape(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /** Persist or report failure — a real device's localStorage has a ~5MB
   * quota and a multi-MB map image's data URL can exceed it (probe finding,
   * 2026-12-03): a failed write must refuse the operation with a message,
   * never throw past the seam or leave a half-applied change. */
  function writeStored(): boolean {
    if (storage === undefined) return true;
    if (overlay === null) {
      storage.removeItem(STUB_OVERLAY_STORAGE_KEY);
      return true;
    }
    try {
      storage.setItem(STUB_OVERLAY_STORAGE_KEY, JSON.stringify(overlay));
      return true;
    } catch {
      return false;
    }
  }

  /** The refusal when the device cannot hold the overlay record. */
  const OVERLAY_STORAGE_MESSAGE =
    "The overlay could not be saved on this device — storage may be full";

  /** Fresh copy: callers never hold the shared state. */
  function copyOverlay(record: GroundworkMapOverlay): GroundworkMapOverlay {
    return { ...record, bounds: { ...record.bounds } };
  }

  /** Data-URL imageRef — the photo pattern (F-007, stub.ts photoRef). */
  function imageDataUrl(photo: GroundworkNewTaskPhoto): string {
    let binary = "";
    const bytes = photo.bytes;
    for (let index = 0; index < bytes.length; index++) {
      binary += String.fromCharCode(bytes[index]);
    }
    return `data:${photo.mime};base64,${btoa(binary)}`;
  }

  return {
    async getOverlay(): Promise<GroundworkGetOverlayResult> {
      if (currentUser() === null) return signedOut("Sign in to see the map overlay");
      return { ok: true, overlay: overlay === null ? null : copyOverlay(overlay) };
    },

    async uploadOverlay(
      input: GroundworkNewOverlay,
    ): Promise<GroundworkUploadOverlayResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to upload the map overlay");
      if (user.role !== "property-manager") {
        return notManager("Only the property manager can manage the map overlay");
      }
      const validated = validateNewOverlay(input);
      if (!validated.ok) return invalid(validated.message);
      // One active overlay per village (M5, smallest change): a new upload
      // replaces the previous record — correct-forward, no delete path.
      overlaySequence += 1;
      const record: GroundworkMapOverlay = {
        id: `overlay-${String(overlaySequence).padStart(4, "0")}`,
        villageKey: DEFAULT_VILLAGE_KEY,
        imageRef: imageDataUrl({
          bytes: validated.value.bytes,
          filename: validated.value.filename,
          mime: validated.value.mime,
        }),
        mime: validated.value.mime,
        filename: validated.value.filename,
        bounds: validated.value.bounds ?? DEFAULT_OVERLAY_BOUNDS,
        opacity: validated.value.opacity,
        visible: true,
        uploadedBy: normalizeIdentity(user.email),
        uploadedAt: now(),
      };
      const previous = overlay;
      overlay = record;
      if (!writeStored()) {
        overlay = previous; // nothing half-applied: the device keeps the old overlay
        return { ok: false, reason: "unavailable", message: OVERLAY_STORAGE_MESSAGE };
      }
      return { ok: true, overlay: copyOverlay(overlay) };
    },

    async updateOverlay(
      _id: string,
      update: GroundworkOverlayUpdate,
    ): Promise<GroundworkUpdateOverlayResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to edit the map overlay");
      if (user.role !== "property-manager") {
        return notManager("Only the property manager can manage the map overlay");
      }
      if (overlay === null) {
        return {
          ok: false,
          reason: "not-found",
          message: "No overlay has been uploaded yet",
        };
      }
      const validated = validateOverlayUpdate(update);
      if (!validated.ok) return invalid(validated.message);
      // §7.17 correct-forward: the edit overwrites the current fields; the
      // audit fields keep who changed what visible.
      const previous = copyOverlay(overlay);
      if (validated.value.bounds !== undefined) {
        overlay.bounds = validated.value.bounds;
      }
      if (validated.value.opacity !== undefined) {
        overlay.opacity = validated.value.opacity;
      }
      if (validated.value.visible !== undefined) {
        overlay.visible = validated.value.visible;
      }
      overlay.editedBy = normalizeIdentity(user.email);
      overlay.editedAt = now();
      if (!writeStored()) {
        overlay = previous; // restore the pre-edit record: no half-applied edit
        return { ok: false, reason: "unavailable", message: OVERLAY_STORAGE_MESSAGE };
      }
      return { ok: true, overlay: copyOverlay(overlay) };
    },
  };
}

/** The stub's fallback bounds when an upload does not name any — the
 * village-scale default view (MapScreen's MAP_CENTER) with a small span. */
export const DEFAULT_OVERLAY_BOUNDS = {
  south: -37.8145,
  west: 144.9615,
  north: -37.8127,
  east: 144.9647,
};
