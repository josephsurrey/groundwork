import { describe, expect, it } from "vitest";
import { createStubOverlays, DEFAULT_OVERLAY_BOUNDS, STUB_OVERLAY_STORAGE_KEY } from "./stub-overlays";
import type { StubStorage } from "./stub";
import type { GroundworkUser } from "./types";

function memoryStorage(): StubStorage & { dump(): string } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    dump: () => map.get(STUB_OVERLAY_STORAGE_KEY) ?? "",
  };
}

const PM: GroundworkUser = {
  email: "PM@groundwork.test",
  displayName: "Pat Manager",
  role: "property-manager",
  enabled: true,
};

const GARDENER: GroundworkUser = {
  email: "gardener@groundwork.test",
  displayName: "Gina Gardener",
  role: "gardening-team",
  enabled: true,
};

function makeOverlays(options: {
  user: GroundworkUser | null;
  storage?: StubStorage;
}) {
  let tick = 0;
  const now = () => `2026-12-03T10:0${tick++}:00Z`;
  return createStubOverlays({
    currentUser: () => options.user,
    now,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  });
}

const UPLOAD = {
  bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
  filename: "village-map.png",
  mime: "image/png",
};

describe("stub overlays seam (F-047)", () => {
  it("starts with no overlay; a signed-in read resolves null", async () => {
    const overlays = makeOverlays({ user: GARDENER });
    await expect(overlays.getOverlay()).resolves.toEqual({
      ok: true,
      overlay: null,
    });
  });

  it("refuses reads when signed out", async () => {
    const overlays = makeOverlays({ user: null });
    const result = await overlays.getOverlay();
    expect(result.ok).toBe(false);
  });

  it("refuses upload and update for a non-PM (PM-gated, deliverable 1)", async () => {
    const overlays = makeOverlays({ user: GARDENER });
    const uploaded = await overlays.uploadOverlay(UPLOAD);
    expect(uploaded.ok).toBe(false);
    const updated = await overlays.updateOverlay("overlay-x", { opacity: 0.5 });
    expect(updated.ok).toBe(false);
  });

  it("refuses upload when signed out", async () => {
    const overlays = makeOverlays({ user: null });
    expect((await overlays.uploadOverlay(UPLOAD)).ok).toBe(false);
  });

  it("a PM upload builds the record: data-URL imageRef, default bounds, audit fields", async () => {
    const overlays = makeOverlays({ user: PM });
    const result = await overlays.uploadOverlay(UPLOAD);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.overlay.imageRef.startsWith("data:image/png;base64,")).toBe(
      true,
    );
    expect(result.overlay.bounds).toEqual(DEFAULT_OVERLAY_BOUNDS);
    expect(result.overlay.opacity).toBe(0.7);
    expect(result.overlay.visible).toBe(true);
    expect(result.overlay.uploadedBy).toBe("pm@groundwork.test");
    expect(result.overlay.villageKey).toBe("default");
  });

  it("a .pdf upload is refused with the image-only message (deliverable 6)", async () => {
    const overlays = makeOverlays({ user: PM });
    const result = await overlays.uploadOverlay({
      ...UPLOAD,
      filename: "village-map.pdf",
      mime: "application/pdf",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("images only");
  });

  it("uploading again replaces the single active overlay (one per village)", async () => {
    const overlays = makeOverlays({ user: PM });
    const first = await overlays.uploadOverlay(UPLOAD);
    const second = await overlays.uploadOverlay({
      bytes: new Uint8Array([1, 2, 3]),
      filename: "revised.jpg",
      mime: "image/jpeg",
      opacity: 0.4,
    });
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.overlay.id).not.toBe(first.overlay.id);
    const listed = await overlays.getOverlay();
    expect(listed.ok && listed.overlay?.filename).toBe("revised.jpg");
    expect(listed.ok && listed.overlay?.opacity).toBe(0.4);
  });

  it("updateOverlay persists bounds, opacity and visibility with audit fields", async () => {
    const overlays = makeOverlays({ user: PM });
    const uploaded = await overlays.uploadOverlay(UPLOAD);
    if (!uploaded.ok) throw new Error("upload failed");
    const bounds = { south: -37.9, west: 144.9, north: -37.8, east: 145 };
    const updated = await overlays.updateOverlay(uploaded.overlay.id, {
      bounds,
      opacity: 0.45,
      visible: false,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.overlay.bounds).toEqual(bounds);
    expect(updated.overlay.opacity).toBe(0.45);
    expect(updated.overlay.visible).toBe(false);
    expect(updated.overlay.editedBy).toBe("pm@groundwork.test");
    expect(updated.overlay.editedAt).toBe("2026-12-03T10:01:00Z");
    const reRead = await overlays.getOverlay();
    expect(reRead.ok && reRead.overlay?.opacity).toBe(0.45);
  });

  it("updateOverlay refuses a not-found id and an empty edit", async () => {
    const overlays = makeOverlays({ user: PM });
    expect((await overlays.updateOverlay("overlay-none", { opacity: 0.5 })).ok).toBe(
      false,
    );
    const uploaded = await overlays.uploadOverlay(UPLOAD);
    if (!uploaded.ok) throw new Error("upload failed");
    const empty = await overlays.updateOverlay(uploaded.overlay.id, {});
    expect(empty.ok).toBe(false);
  });

  it("the record survives a reload: a second instance over the same storage restores it (AC 1)", async () => {
    const storage = memoryStorage();
    const first = makeOverlays({ user: PM, storage });
    const uploaded = await first.uploadOverlay(UPLOAD);
    if (!uploaded.ok) throw new Error("upload failed");
    await first.updateOverlay(uploaded.overlay.id, { opacity: 0.35 });
    // Simulated reload: a fresh instance (the signed-in session persists
    // separately through its own storage key) reads the same storage.
    const second = makeOverlays({ user: PM, storage });
    const restored = await second.getOverlay();
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.overlay?.filename).toBe("village-map.png");
    expect(restored.overlay?.opacity).toBe(0.35);
    expect(restored.overlay?.visible).toBe(true);
    expect(restored.overlay?.imageRef.startsWith("data:image/png;base64,")).toBe(
      true,
    );
  });

  it("corrupted storage falls back to no overlay instead of crashing", async () => {
    const storage = memoryStorage();
    storage.setItem(STUB_OVERLAY_STORAGE_KEY, "{not json");
    const overlays = makeOverlays({ user: PM, storage });
    await expect(overlays.getOverlay()).resolves.toEqual({
      ok: true,
      overlay: null,
    });
  });

  it("parseable-but-shapeless storage also falls back to no overlay (probe P1, 2026-12-03: a field-missing record crashed the map screen's render)", async () => {
    const storage = memoryStorage();
    storage.setItem(
      STUB_OVERLAY_STORAGE_KEY,
      JSON.stringify({
        id: "overlay-poison",
        villageKey: "default",
        imageRef: "data:image/png;base64,AAAA",
        mime: "image/png",
        filename: "poison.png",
        bounds: null,
        opacity: "not-a-number",
        visible: "yes",
        uploadedBy: "x",
        uploadedAt: "y",
      }),
    );
    const overlays = makeOverlays({ user: PM, storage });
    await expect(overlays.getOverlay()).resolves.toEqual({
      ok: true,
      overlay: null,
    });
    // The seam stays usable: a fresh upload writes a sane record.
    const uploaded = await overlays.uploadOverlay(UPLOAD);
    expect(uploaded.ok).toBe(true);
    await expect(overlays.getOverlay()).resolves.toEqual({
      ok: true,
      overlay: uploaded.ok ? uploaded.overlay : null,
    });
  });

  it("a stored record with out-of-range bounds is treated as corrupted, not loaded", async () => {
    const storage = memoryStorage();
    storage.setItem(
      STUB_OVERLAY_STORAGE_KEY,
      JSON.stringify({
        id: "overlay-0001",
        villageKey: "default",
        imageRef: "data:image/png;base64,AAAA",
        mime: "image/png",
        filename: "wide.png",
        bounds: { south: -500, west: 144.96, north: -37.8, east: 144.97 },
        opacity: 0.7,
        visible: true,
        uploadedBy: "pm",
        uploadedAt: "2026-12-03T00:00:00Z",
      }),
    );
    const overlays = makeOverlays({ user: PM, storage });
    await expect(overlays.getOverlay()).resolves.toEqual({
      ok: true,
      overlay: null,
    });
  });

  it("a storage write failure (e.g. the ~5MB localStorage quota hit by a real multi-MB map image's data URL) refuses the upload with a message instead of throwing past the seam", async () => {
    const full: StubStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError: storage full");
      },
      removeItem: () => {},
    };
    const overlays = makeOverlays({ user: PM, storage: full });
    const result = await overlays.uploadOverlay(UPLOAD);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
    // The seam state is unchanged: a read still resolves no overlay.
    await expect(overlays.getOverlay()).resolves.toEqual({
      ok: true,
      overlay: null,
    });
  });

  it("an update whose storage write fails refuses with a message and leaves the record unedited", async () => {
    let failWrites = false;
    const flaky: StubStorage = {
      getItem: () => null,
      setItem: () => {
        if (failWrites) throw new Error("QuotaExceededError: storage full");
      },
      removeItem: () => {},
    };
    const overlays = makeOverlays({ user: PM, storage: flaky });
    const uploaded = await overlays.uploadOverlay(UPLOAD);
    expect(uploaded.ok).toBe(true);
    if (!uploaded.ok) return;
    failWrites = true;
    const result = await overlays.updateOverlay(uploaded.overlay.id, {
      opacity: 0.2,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message.length).toBeGreaterThan(0);
    // The in-memory record kept its pre-failure values: re-enabling the
    // storage reads back the untouched overlay (no half-applied edit).
    failWrites = false;
    const reread = await overlays.getOverlay();
    expect(reread.ok && reread.overlay?.opacity).toBe(0.7);
  });

  it("reads hand out fresh copies: mutating a result never touches the seam state", async () => {
    const overlays = makeOverlays({ user: PM });
    const uploaded = await overlays.uploadOverlay(UPLOAD);
    if (!uploaded.ok) throw new Error("upload failed");
    uploaded.overlay.bounds.south = 0;
    uploaded.overlay.opacity = 0.1;
    const reRead = await overlays.getOverlay();
    expect(reRead.ok && reRead.overlay?.opacity).toBe(0.7);
    expect(reRead.ok && reRead.overlay?.bounds.south).toBe(
      DEFAULT_OVERLAY_BOUNDS.south,
    );
  });
});
