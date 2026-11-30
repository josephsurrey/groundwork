// Metadata-only assertions (F-009 spec, text-only rule): dimension cap,
// byte shrink, output mime — never pixels. The codec is injected, so the
// pure logic runs deterministically in node without a real canvas.
import { describe, expect, it, vi } from "vitest";
import { compressPhoto, PHOTO_MAX_DIMENSION } from "./photo";
import type { PhotoCodec, PhotoSize } from "./photo";
import type { GroundworkNewTaskPhoto } from "./data/types";

/** Runtime-generated "typical" photo bytes: bigger than a compressed one. */
function fixturePhoto(
  bytes = new Uint8Array(2048),
  mime = "image/png",
): GroundworkNewTaskPhoto {
  return { bytes, filename: "garden-bed.png", mime };
}

interface CodecDouble {
  codec: PhotoCodec;
  decodeSize: ReturnType<typeof vi.fn>;
  encodeJpeg: ReturnType<typeof vi.fn>;
}

/** Deterministic codec double with recorded calls. */
function codecDouble(
  source: PhotoSize,
  outputBytes = 256,
): CodecDouble {
  const decodeSize = vi.fn(async (): Promise<PhotoSize> => source);
  const encodeJpeg = vi.fn(
    async (): Promise<Uint8Array> => new Uint8Array(outputBytes),
  );
  const codec: PhotoCodec = { decodeSize, encodeJpeg };
  return { codec, decodeSize, encodeJpeg };
}

describe("compressPhoto (F-009)", () => {
  it("refuses a non-image mime by the allowlist path without decoding", async () => {
    const double = codecDouble({ width: 800, height: 600 });
    const result = await compressPhoto(fixturePhoto(undefined, "image/gif"), double.codec);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("Photos must be JPEG, PNG, or WebP");
    }
    expect(double.decodeSize).not.toHaveBeenCalled();
    expect(double.encodeJpeg).not.toHaveBeenCalled();
  });

  it("caps the longest side at 1600 and keeps the aspect ratio", async () => {
    const double = codecDouble({ width: 3200, height: 2400 });
    const result = await compressPhoto(fixturePhoto(), double.codec);

    expect(result.ok).toBe(true);
    expect(double.encodeJpeg.mock.calls[0]?.[2]).toEqual({
      width: 1600,
      height: 1200,
    });
    if (result.ok) {
      expect(result.size).toEqual({
        width: PHOTO_MAX_DIMENSION,
        height: 1200,
      });
    }
  });

  it("caps a portrait photo the same way", async () => {
    const double = codecDouble({ width: 1080, height: 2400 });
    const result = await compressPhoto(fixturePhoto(), double.codec);

    expect(result.ok).toBe(true);
    expect(double.encodeJpeg.mock.calls[0]?.[2]).toEqual({
      width: 720,
      height: 1600,
    });
  });

  it("never upscales a photo already within the cap", async () => {
    const double = codecDouble({ width: 800, height: 600 });
    const result = await compressPhoto(fixturePhoto(), double.codec);

    expect(result.ok).toBe(true);
    expect(double.encodeJpeg.mock.calls[0]?.[2]).toEqual({
      width: 800,
      height: 600,
    });
  });

  it("returns JPEG bytes, the encoder's output size, and the original filename", async () => {
    const double = codecDouble({ width: 800, height: 600 }, 256);
    const result = await compressPhoto(fixturePhoto(), double.codec);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.photo.mime).toBe("image/jpeg");
      expect(result.photo.filename).toBe("garden-bed.png");
      expect(result.photo.bytes).toEqual(new Uint8Array(256));
      expect(result.size).toEqual({ width: 800, height: 600 });
    }
  });

  it("shrinks a typical fixture: output bytes smaller than input", async () => {
    const double = codecDouble({ width: 3200, height: 2400 }, 256);
    const result = await compressPhoto(fixturePhoto(), double.codec);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.photo.bytes.length).toBeLessThan(2048);
    }
  });

  it("refuses empty bytes before decoding", async () => {
    const double = codecDouble({ width: 800, height: 600 });
    const result = await compressPhoto(
      fixturePhoto(new Uint8Array(0)),
      double.codec,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("A photo could not be read");
    }
    expect(double.decodeSize).not.toHaveBeenCalled();
  });

  it("refuses with a readable message when the bytes cannot be decoded", async () => {
    const decodeSize = vi.fn(async (): Promise<PhotoSize> => {
      throw new Error("bad bytes");
    });
    const codec: PhotoCodec = {
      decodeSize,
      encodeJpeg: vi.fn(async (): Promise<Uint8Array> => new Uint8Array(8)),
    };
    const result = await compressPhoto(fixturePhoto(), codec);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("A photo could not be read");
    }
  });

  it("refuses with a retry message when the re-encode fails", async () => {
    const encodeJpeg = vi.fn(async (): Promise<Uint8Array> => {
      throw new Error("encoder broke");
    });
    const codec: PhotoCodec = {
      decodeSize: vi.fn(async (): Promise<PhotoSize> => ({
        width: 800,
        height: 600,
      })),
      encodeJpeg,
    };
    const result = await compressPhoto(fixturePhoto(), codec);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("A photo could not be compressed. Try again.");
    }
  });
});

// ---- gv-tester additions (F-009 verification pass: boundary pins) ----

describe("compressPhoto edges (gv-tester, F-009)", () => {
  it("accepts webp via the allowlist and re-encodes it as JPEG", async () => {
    const double = codecDouble({ width: 800, height: 600 });
    const result = await compressPhoto(
      fixturePhoto(undefined, "image/webp"),
      double.codec,
    );

    expect(result.ok).toBe(true);
    expect(double.encodeJpeg.mock.calls[0]?.[1]).toBe("image/webp");
    if (result.ok) {
      expect(result.photo.mime).toBe("image/jpeg");
    }
  });

  it("leaves a photo already exactly at the cap unscaled", async () => {
    const double = codecDouble({ width: 1600, height: 900 });
    await compressPhoto(fixturePhoto(), double.codec);

    expect(double.encodeJpeg.mock.calls[0]?.[2]).toEqual({
      width: 1600,
      height: 900,
    });
  });

  it("floors the target dimensions at 1px for a degenerate 1×1 photo", async () => {
    const double = codecDouble({ width: 1, height: 1 });
    const result = await compressPhoto(fixturePhoto(), double.codec);

    expect(result.ok).toBe(true);
    expect(double.encodeJpeg.mock.calls[0]?.[2]).toEqual({ width: 1, height: 1 });
  });

  it("refuses an uppercase mime (exact allowlist match, mirrors the seam)", async () => {
    const double = codecDouble({ width: 800, height: 600 });
    const result = await compressPhoto(
      fixturePhoto(undefined, "IMAGE/PNG"),
      double.codec,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("Photos must be JPEG, PNG, or WebP");
    }
    expect(double.decodeSize).not.toHaveBeenCalled();
  });
});
