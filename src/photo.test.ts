// Metadata-only assertions (F-009 spec, text-only rule): dimension cap,
// byte shrink, output mime — never pixels. The codec is injected, so the
// pure logic runs deterministically in node without a real canvas.
import { describe, expect, it, vi } from "vitest";
import { compressPhoto, browserCodec, PHOTO_MAX_DIMENSION, PHOTO_JPEG_QUALITY } from "./photo";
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

describe("browserCodec (F-042, PROP-20 photo owner)", () => {
  /**
   * The real codec's browser pieces are injected at their global seams:
   * createImageBitmap (decoding) and document.createElement("canvas")
   * (downscale + re-encode). Node has neither, so each test stubs both —
   * deterministic, and the assertions stay on metadata/bytes (text-only
   * working agreement: never pixels).
   */
  interface FakeBitmap {
    width: number;
    height: number;
    close: ReturnType<typeof vi.fn>;
  }

  function stubDecode(bitmap: FakeBitmap | Error): ReturnType<typeof vi.fn> {
    const decode = vi.fn(async () => {
      if (bitmap instanceof Error) throw bitmap;
      return bitmap;
    });
    vi.stubGlobal("createImageBitmap", decode);
    return decode;
  }

  function stubCanvas(options: {
    ctx?: Record<string, ReturnType<typeof vi.fn>> | null;
    blob?: Blob | null;
  }): { canvas: Record<string, unknown>; toBlob: ReturnType<typeof vi.fn> } {
    const toBlob = vi.fn(
      (callback: (blob: Blob | null) => void) => callback(options.blob ?? null),
    );
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => options.ctx ?? null),
      toBlob,
    };
    vi.stubGlobal("document", { createElement: vi.fn(() => canvas) });
    return { canvas, toBlob };
  }

  const BYTES = new Uint8Array([1, 2, 3, 4]);

  it("decodeSize reads the decoded bitmap's dimensions and closes it", async () => {
    const close = vi.fn();
    const decode = stubDecode({ width: 800, height: 600, close });
    const codec = browserCodec();

    const size = await codec.decodeSize(BYTES, "image/png");

    expect(size).toEqual({ width: 800, height: 600 });
    expect(close).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);
    const blob = decode.mock.calls[0]?.[0] as Blob;
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/png");
  });

  it("encodeJpeg downscales through the canvas and returns the re-encoded JPEG bytes", async () => {
    const close = vi.fn();
    stubDecode({ width: 800, height: 600, close });
    const drawImage = vi.fn();
    const output = new Uint8Array([9, 8, 7]);
    const { canvas, toBlob } = stubCanvas({
      ctx: { drawImage },
      blob: new Blob([output], { type: "image/jpeg" }),
    });
    const codec = browserCodec();

    const bytes = await codec.encodeJpeg(BYTES, "image/png", {
      width: 400,
      height: 300,
    });

    expect([...bytes]).toEqual([9, 8, 7]);
    // The canvas was sized to the target and drew the decoded source.
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(300);
    expect(drawImage.mock.calls[0]?.slice(1)).toEqual([0, 0, 400, 300]);
    // The JPEG re-encode strips EXIF (§6) — the codec asks for image/jpeg.
    expect(toBlob.mock.calls[0]?.slice(1)).toEqual([
      "image/jpeg",
      PHOTO_JPEG_QUALITY,
    ]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("encodeJpeg refuses when the canvas context is unavailable, closing the bitmap", async () => {
    const close = vi.fn();
    stubDecode({ width: 800, height: 600, close });
    stubCanvas({ ctx: null });
    const codec = browserCodec();

    await expect(
      codec.encodeJpeg(BYTES, "image/png", { width: 400, height: 300 }),
    ).rejects.toThrow("canvas unavailable");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("encodeJpeg refuses when the canvas cannot re-encode as JPEG", async () => {
    const close = vi.fn();
    stubDecode({ width: 800, height: 600, close });
    stubCanvas({ ctx: { drawImage: vi.fn() }, blob: null });
    const codec = browserCodec();

    await expect(
      codec.encodeJpeg(BYTES, "image/png", { width: 400, height: 300 }),
    ).rejects.toThrow("could not re-encode as JPEG");
  });

  it("a decode failure surfaces through compressPhoto with the real codec as an unreadable photo", async () => {
    stubDecode(new Error("bad bytes"));
    stubCanvas({});
    const result = await compressPhoto(fixturePhoto(), browserCodec());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe("A photo could not be read");
    }
  });

  it("an encode failure surfaces through compressPhoto with the real codec as a retryable compression error", async () => {
    stubDecode({ width: 800, height: 600, close: vi.fn() });
    // No canvas at all: createElement throws like a locked-down renderer.
    vi.stubGlobal("document", {
      createElement: vi.fn(() => {
        throw new Error("canvas blocked");
      }),
    });
    const result = await compressPhoto(fixturePhoto(), browserCodec());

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

