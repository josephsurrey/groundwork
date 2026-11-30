import { TASK_PHOTO_MIME_ALLOWLIST } from "./data/task-validation";
import type { GroundworkNewTaskPhoto } from "./data/types";

/**
 * §6 Volume row: photos 1–2 per task with client-side compression always —
 * photos are downscaled/re-encoded on the phone before upload or offline
 * queueing, never sent at camera size.
 */
export const PHOTO_MAX_DIMENSION = 1600;
export const PHOTO_JPEG_QUALITY = 0.7;

export interface PhotoSize {
  width: number;
  height: number;
}

/**
 * The browser-specific pieces of compression, injected so unit tests run the
 * pure logic deterministically (jsdom has no canvas decoder or encoder).
 */
export interface PhotoCodec {
  decodeSize(bytes: Uint8Array, mime: string): Promise<PhotoSize>;
  encodeJpeg(
    bytes: Uint8Array,
    mime: string,
    target: PhotoSize,
  ): Promise<Uint8Array>;
}

/**
 * Real browser codec: createImageBitmap decodes, a canvas downscales, and
 * toBlob re-encodes as JPEG. The canvas re-encode also strips EXIF metadata
 * (including GPS tags) — a privacy plus of client-side compression.
 */
export function browserCodec(): PhotoCodec {
  async function decodeBitmap(
    bytes: Uint8Array,
    mime: string,
  ): Promise<ImageBitmap> {
    return createImageBitmap(new Blob([bytes], { type: mime }));
  }
  return {
    async decodeSize(bytes, mime) {
      const source = await decodeBitmap(bytes, mime);
      const size = { width: source.width, height: source.height };
      source.close();
      return size;
    },
    async encodeJpeg(bytes, mime, target) {
      const source = await decodeBitmap(bytes, mime);
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext("2d");
      if (ctx === null) {
        source.close();
        throw new Error("canvas unavailable");
      }
      ctx.drawImage(source, 0, 0, target.width, target.height);
      source.close();
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, "image/jpeg", PHOTO_JPEG_QUALITY);
      });
      if (blob === null) throw new Error("could not re-encode as JPEG");
      return new Uint8Array(await blob.arrayBuffer());
    },
  };
}

export type CompressPhotoResult =
  | { ok: true; photo: GroundworkNewTaskPhoto; size: PhotoSize }
  | { ok: false; message: string };

/**
 * On-device compression (F-009): downscales to a longest side of
 * PHOTO_MAX_DIMENSION and re-encodes as JPEG before the bytes reach the seam.
 * Runs at file-select time on the capture screen, so the seam call only ever
 * sees compressed bytes. Refusals reuse the seam's capture-form copy so the
 * screen never shows two phrasings for the same rule.
 */
export async function compressPhoto(
  photo: GroundworkNewTaskPhoto,
  codec: PhotoCodec = browserCodec(),
): Promise<CompressPhotoResult> {
  if (!TASK_PHOTO_MIME_ALLOWLIST.includes(photo.mime)) {
    return { ok: false, message: "Photos must be JPEG, PNG, or WebP" };
  }
  if (photo.bytes.length === 0) {
    return { ok: false, message: "A photo could not be read" };
  }
  let size: PhotoSize;
  try {
    size = await codec.decodeSize(photo.bytes, photo.mime);
  } catch {
    return { ok: false, message: "A photo could not be read" };
  }
  const longest = Math.max(size.width, size.height);
  const scale =
    longest > PHOTO_MAX_DIMENSION ? PHOTO_MAX_DIMENSION / longest : 1;
  const target: PhotoSize = {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
  try {
    const bytes = await codec.encodeJpeg(photo.bytes, photo.mime, target);
    return {
      ok: true,
      photo: { ...photo, bytes, mime: "image/jpeg" },
      size: target,
    };
  } catch {
    return { ok: false, message: "A photo could not be compressed. Try again." };
  }
}
