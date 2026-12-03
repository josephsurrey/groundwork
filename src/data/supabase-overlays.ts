import { normalizeIdentity } from "./task-validation";
import { validateNewOverlay, validateOverlayUpdate } from "./overlay-validation";
import { signedOut } from "./supabase-client";
import type {
  SupabaseDataClient,
  SupabaseOverlayInsert,
  SupabaseOverlayRow,
  SupabaseOverlayUpdate,
} from "./supabase-client";
import { newOverlayId, OVERLAY_BUCKET } from "./supabase-rows";
import type {
  GroundworkConnectivity,
  GroundworkGetOverlayResult,
  GroundworkMapOverlay,
  GroundworkNewOverlay,
  GroundworkOverlays,
  GroundworkOverlayUpdate,
  GroundworkUpdateOverlayResult,
  GroundworkUploadOverlayResult,
  GroundworkUser,
} from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";

export interface SupabaseOverlaysDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  currentUser(): Promise<GroundworkUser | null>;
}

const OVERLAY_MESSAGES = {
  offlineRead: "The map overlay is unavailable offline",
  offlineWrite: "The map overlay is managed online; reconnect to edit it",
  notFound: "No overlay has been uploaded yet",
  notManager: "Only the property manager can manage the map overlay",
} as const;

/** Signed URLs stay valid for one hour — long enough for a tracing session
 * (F-047 deliverable 3); the next screen mount re-resolves a fresh one. */
const OVERLAY_URL_TTL_SECONDS = 3600;

/**
 * §7.6 map overlays on the Supabase provider (F-047): PM-gated upload/
 * update, signed-in reads, one village-scoped table (§7.15, migration
 * 0005_map_overlays.sql). Overlays stay ONLINE-managed — §7.9 enumerates
 * the offline ops (task creation, photos, status changes) and overlay CRUD
 * is not one of them (the F-045 zones precedent), so nothing here touches
 * the outbox: offline attempts are refused up front with a clear message
 * instead of queueing a doomed request. The image uploads to the private
 * map-overlays bucket; reads resolve the stored path to a short-lived
 * signed URL (the seam record's imageRef carries the renderable URL).
 */
export function createSupabaseOverlays(
  deps: SupabaseOverlaysDeps,
): GroundworkOverlays {
  const { client, connectivity, currentUser } = deps;

  const notManager = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const offlineRefusal = (): {
    ok: false;
    reason: "unavailable";
    message: string;
  } => ({
    ok: false,
    reason: "unavailable",
    message: OVERLAY_MESSAGES.offlineWrite,
  });

  function rowToOverlay(row: SupabaseOverlayRow, imageUrl: string): GroundworkMapOverlay {
    const bounds = row.bounds ?? { south: 0, west: 0, north: 0, east: 0 };
    const overlay: GroundworkMapOverlay = {
      id: row.id,
      villageKey: row.village_key,
      imageRef: imageUrl,
      mime: row.mime ?? "",
      filename: row.filename ?? "",
      bounds: { ...bounds },
      opacity: row.opacity ?? 0,
      visible: row.visible ?? false,
      uploadedBy: row.uploaded_by ?? "",
      uploadedAt: row.uploaded_at ?? "",
    };
    if (row.edited_by !== null && row.edited_by !== undefined) {
      overlay.editedBy = row.edited_by;
    }
    if (row.edited_at !== null && row.edited_at !== undefined) {
      overlay.editedAt = row.edited_at;
    }
    return overlay;
  }

  async function readOverlayRow(): Promise<SupabaseOverlayRow | null> {
    const { data, error } = await client
      .from("map_overlays")
      .select()
      .eq("village_key", DEFAULT_VILLAGE_KEY)
      .limit(1);
    if (error !== null) {
      throw new Error(`Could not read the map overlay: ${error.message}`);
    }
    return (data ?? [])[0] ?? null;
  }

  /** Resolves the stored storage path to a renderable signed URL; the row's
   * path is kept as-is when resolution fails (a broken image beats a dead
   * screen — the overlay stays inspectable in the info line). */
  async function signedImageUrl(path: string): Promise<string> {
    const { data, error } = await client
      .storage
      .from(OVERLAY_BUCKET)
      .createSignedUrl(path, OVERLAY_URL_TTL_SECONDS);
    if (error !== null || data === null) {
      return path;
    }
    return data.signedUrl;
  }

  return {
    /** The village's active overlay (null when none) — signed-in read. */
    async getOverlay(): Promise<GroundworkGetOverlayResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see the map overlay");
      if (!connectivity.online) {
        return {
          ok: false,
          reason: "unavailable",
          message: OVERLAY_MESSAGES.offlineRead,
        };
      }
      let row: SupabaseOverlayRow | null;
      try {
        row = await readOverlayRow();
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Could not load the map overlay",
        };
      }
      if (row === null) return { ok: true, overlay: null };
      return {
        ok: true,
        overlay: rowToOverlay(row, await signedImageUrl(row.image_ref ?? "")),
      };
    },

    /** PM-only: upload a new overlay image (replaces any existing one). */
    async uploadOverlay(
      input: GroundworkNewOverlay,
    ): Promise<GroundworkUploadOverlayResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to upload the map overlay");
      if (user.role !== "property-manager") {
        return notManager(OVERLAY_MESSAGES.notManager);
      }
      if (!connectivity.online) return offlineRefusal();
      const validated = validateNewOverlay(input);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const id = newOverlayId();
      const path = overlayStoragePath(id, validated.value.filename);
      // The image uploads before the row insert: an overlay row never
      // points at a missing object (F-007's rule). A rejected insert may
      // orphan the uploaded object — acceptable, storage objects without a
      // row are inert.
      const { error: uploadError } = await client.storage
        .from(OVERLAY_BUCKET)
        .upload(path, validated.value.bytes, {
          contentType: validated.value.mime,
          upsert: true,
        });
      if (uploadError !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the map image: ${uploadError.message}`,
        };
      }
      const row: SupabaseOverlayInsert = {
        id,
        village_key: DEFAULT_VILLAGE_KEY,
        image_ref: path,
        mime: validated.value.mime,
        filename: validated.value.filename,
        bounds: validated.value.bounds ?? DEFAULT_OVERLAY_BOUNDS,
        opacity: validated.value.opacity,
        visible: true,
        uploaded_by: normalizeIdentity(user.email),
        uploaded_at: new Date().toISOString(),
        edited_by: null,
        edited_at: null,
      };
      const { error } = await client.from("map_overlays").insert(row);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the map overlay: ${error.message}`,
        };
      }
      // The screen renders the returned record straight away, so imageRef
      // must be the renderable signed URL here too (the same contract as
      // getOverlay) — the raw path would break the just-uploaded image.
      return {
        ok: true,
        overlay: rowToOverlay(row, await signedImageUrl(path)),
      };
    },

    /** PM-only: adjust bounds, opacity and/or visibility (§7.17). */
    async updateOverlay(
      id: string,
      update: GroundworkOverlayUpdate,
    ): Promise<GroundworkUpdateOverlayResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to edit the map overlay");
      if (user.role !== "property-manager") {
        return notManager(OVERLAY_MESSAGES.notManager);
      }
      if (!connectivity.online) return offlineRefusal();
      let row: SupabaseOverlayRow | null;
      try {
        row = await readOverlayRow();
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Could not load the map overlay",
        };
      }
      if (row === null || row.id !== id.trim()) {
        return {
          ok: false,
          reason: "not-found",
          message: OVERLAY_MESSAGES.notFound,
        };
      }
      const validated = validateOverlayUpdate(update);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const changes: SupabaseOverlayUpdate = {
        ...validated.value,
        edited_by: normalizeIdentity(user.email),
        edited_at: new Date().toISOString(),
      };
      const { error } = await client
        .from("map_overlays")
        .update(changes)
        .eq("id", row.id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the map overlay: ${error.message}`,
        };
      }
      // Same contract as getOverlay (see upload): the screen renders this
      // record straight away, so the signed URL — not the raw path.
      return {
        ok: true,
        overlay: rowToOverlay(
          { ...row, ...changes } as SupabaseOverlayRow,
          await signedImageUrl(row.image_ref ?? ""),
        ),
      };
    },
  };
}

/** Storage path: village/overlay-id-filename — village-scoped from the
 * start (§7.15), the taskPhotoPath pattern. */
export function overlayStoragePath(id: string, filename: string): string {
  const safe = filename.trim().replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${DEFAULT_VILLAGE_KEY}/${id}-${safe.length > 0 ? safe : "overlay"}`;
}

/** The fallback bounds when an upload does not name any — the village-scale
 * default view the map screen boots to (MapScreen's MAP_CENTER). */
export const DEFAULT_OVERLAY_BOUNDS = {
  south: -37.8145,
  west: 144.9615,
  north: -37.8127,
  east: 144.9647,
};
