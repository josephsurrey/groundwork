import { describe, expect, it, vi } from "vitest";
import { createSupabaseOverlays, overlayStoragePath } from "./supabase-overlays";
import type {
  SupabaseDataClient,
  SupabaseOverlayRow,
} from "./supabase-client";
import type { GroundworkConnectivity } from "./types";

const PM = {
  email: "pm@groundwork.test",
  displayName: "Pat Manager",
  role: "property-manager" as const,
  enabled: true,
};

const GARDENER = {
  email: "gardener@groundwork.test",
  displayName: "Gina Gardener",
  role: "gardening-team" as const,
  enabled: true,
};

const online: GroundworkConnectivity = {
  get online() {
    return true;
  },
  onChange: () => () => {},
};

const offline: GroundworkConnectivity = {
  get online() {
    return false;
  },
  onChange: () => () => {},
};

interface HarnessOptions {
  user?: typeof PM | typeof GARDENER | null;
  rows?: SupabaseOverlayRow[] | null;
  readError?: { message: string } | null;
  insertError?: { message: string } | null;
  uploadError?: { message: string } | null;
  signedUrl?: string | null;
}

function harness(options: HarnessOptions = {}) {
  const user = options.user === undefined ? PM : options.user;
  const rows = options.rows;
  const upload = vi.fn(async () => ({
    data: { path: "default/x" },
    error: options.uploadError ?? null,
  }));
  const createSignedUrl = vi.fn(async () => ({
    data: options.signedUrl === null ? null : { signedUrl: options.signedUrl ?? "https://signed.example/overlay" },
    error: null,
  }));
  const insert = vi.fn(async () => ({ error: options.insertError ?? null }));
  const updateChanges = vi.fn();
  const updateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (
      onFulfilled: (value: { error: null }) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve({ error: null }).then(onFulfilled, onRejected),
  };
  const update = vi.fn((changes: unknown) => {
    updateChanges(changes);
    return updateQuery;
  });
  const query = {
    eq: vi.fn(() => query),
    limit: vi.fn(() => query),
    then: (
      onFulfilled: (value: {
        data: SupabaseOverlayRow[] | null;
        error: typeof options.readError;
      }) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) =>
      Promise.resolve({
        data: rows ?? null,
        error: options.readError ?? null,
      }).then(onFulfilled, onRejected),
  };
  const select = vi.fn(() => query);
  const from = vi.fn((table: string) =>
    table === "map_overlays"
      ? { select, insert, update }
      : { select, insert, update },
  );
  const client = {
    from,
    storage: { from: vi.fn(() => ({ upload, createSignedUrl })) },
  } as unknown as SupabaseDataClient;
  const overlays = createSupabaseOverlays({
    client,
    connectivity: online,
    currentUser: async () => user,
  });
  return { overlays, upload, createSignedUrl, insert, update, select, from, client };
}

const UPLOAD = {
  bytes: new Uint8Array([1, 2, 3]),
  filename: "village-map.png",
  mime: "image/png",
  bounds: { south: -37.82, west: 144.96, north: -37.81, east: 144.97 },
  opacity: 0.6,
};

function overlayRow(overrides: Partial<SupabaseOverlayRow> = {}): SupabaseOverlayRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    village_key: "default",
    image_ref: "default/11111111-1111-4111-8111-111111111111-village-map.png",
    mime: "image/png",
    filename: "village-map.png",
    bounds: { south: -37.82, west: 144.96, north: -37.81, east: 144.97 },
    opacity: 0.6,
    visible: true,
    uploaded_by: "pm@groundwork.test",
    uploaded_at: "2026-12-03T09:00:00Z",
    edited_by: null,
    edited_at: null,
    ...overrides,
  };
}

describe("supabase overlays adapter (F-047)", () => {
  it("getOverlay resolves null when no row exists", async () => {
    const { overlays, select } = harness({ rows: [] });
    const result = await overlays.getOverlay();
    expect(result).toEqual({ ok: true, overlay: null });
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("getOverlay maps the row and resolves the stored path to a signed URL", async () => {
    const row = overlayRow();
    const { overlays, createSignedUrl } = harness({ rows: [row], signedUrl: "https://signed.example/u" });
    const result = await overlays.getOverlay();
    expect(result.ok).toBe(true);
    if (!result.ok || result.overlay === null) return;
    expect(result.overlay.imageRef).toBe("https://signed.example/u");
    expect(result.overlay.bounds).toEqual(row.bounds);
    expect(result.overlay.opacity).toBe(0.6);
    expect(result.overlay.visible).toBe(true);
    expect(createSignedUrl).toHaveBeenCalledWith(row.image_ref, 3600);
  });

  it("signed-URL resolution failure degrades to the stored path, not a dead screen", async () => {
    const row = overlayRow();
    const { overlays } = harness({ rows: [row], signedUrl: null });
    const result = await overlays.getOverlay();
    expect(result.ok && result.overlay !== null && result.overlay.imageRef).toBe(row.image_ref);
  });

  it("getOverlay refuses signed-out users", async () => {
    const { overlays } = harness({ user: null, rows: [] });
    expect((await overlays.getOverlay()).ok).toBe(false);
  });

  it("getOverlay refuses offline reads (overlays are online-managed)", async () => {
    const { client } = harness({ rows: [] });
    const overlays = createSupabaseOverlays({
      client,
      connectivity: offline,
      currentUser: async () => PM,
    });
    const result = await overlays.getOverlay();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("offline");
  });

  it("upload is PM-gated: a non-PM is refused before any request", async () => {
    const { overlays, upload, from } = harness({ user: GARDENER });
    const result = await overlays.uploadOverlay(UPLOAD);
    expect(result.ok).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("upload refuses offline (overlays are online-managed, F-045 precedent)", async () => {
    const client = harness({ rows: [] }).client;
    const overlays = createSupabaseOverlays({
      client,
      connectivity: offline,
      currentUser: async () => PM,
    });
    const result = await overlays.uploadOverlay(UPLOAD);
    expect(result.ok).toBe(false);
  });

  it("upload stores the image under the village-scoped path, then inserts the row", async () => {
    const { overlays, upload, insert } = harness({ rows: [] });
    const result = await overlays.uploadOverlay(UPLOAD);
    expect(result.ok).toBe(true);
    const path = overlayStoragePath("test-id", "village-map.png");
    expect(upload).toHaveBeenCalledWith(
      expect.stringMatching(/village-map\.png$/),
      UPLOAD.bytes,
      { contentType: "image/png", upsert: true },
    );
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        mime: "image/png",
        bounds: UPLOAD.bounds,
        opacity: 0.6,
        visible: true,
        uploaded_by: "pm@groundwork.test",
      }),
    );
    expect(path).toBe("default/test-id-village-map.png");
  });

  it("upload returns a renderable imageRef (signed URL, not the raw path) — the screen renders the record straight away", async () => {
    const { overlays, createSignedUrl } = harness({ rows: [] });
    const result = await overlays.uploadOverlay(UPLOAD);
    expect(result.ok).toBe(true);
    if (!result.ok || result.overlay === null) return;
    expect(result.overlay.imageRef).toBe("https://signed.example/overlay");
    expect(createSignedUrl).toHaveBeenCalledTimes(1);
  });

  it("upload propagates storage and insert errors as unavailable", async () => {
    const uploadFail = harness({ rows: [], uploadError: { message: "bucket down" } });
    const uploadResult = await uploadFail.overlays.uploadOverlay(UPLOAD);
    expect(uploadResult.ok).toBe(false);
    if (!uploadResult.ok) {
      expect(uploadResult.message).toContain("bucket down");
    }
    const insertFail = harness({ rows: [], insertError: { message: "insert refused" } });
    const insertResult = await insertFail.overlays.uploadOverlay(UPLOAD);
    expect(insertResult.ok).toBe(false);
  });

  it("upload refuses a non-image at the seam too (deliverable 6)", async () => {
    const { overlays, upload } = harness({ rows: [] });
    const result = await overlays.uploadOverlay({
      ...UPLOAD,
      filename: "village-map.pdf",
      mime: "application/pdf",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("images only");
    expect(upload).not.toHaveBeenCalled();
  });

  it("update writes the audit fields with the changes", async () => {
    const row = overlayRow();
    const { overlays, update } = harness({ rows: [row] });
    const result = await overlays.updateOverlay(row.id, { opacity: 0.2, visible: false });
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        opacity: 0.2,
        visible: false,
        edited_by: "pm@groundwork.test",
      }),
    );
  });

  it("update returns a renderable imageRef (signed URL, not the raw path) — the screen re-renders the layer with it", async () => {
    const row = overlayRow();
    const { overlays, createSignedUrl } = harness({ rows: [row], signedUrl: "https://signed.example/after-update" });
    const result = await overlays.updateOverlay(row.id, { opacity: 0.2 });
    expect(result.ok).toBe(true);
    if (!result.ok || result.overlay === null) return;
    expect(result.overlay.imageRef).toBe("https://signed.example/after-update");
    expect(createSignedUrl).toHaveBeenCalledWith(row.image_ref, 3600);
  });

  it("update refuses a not-found id and an empty edit", async () => {
    const row = overlayRow();
    const { overlays } = harness({ rows: [row] });
    expect((await overlays.updateOverlay("other-id", { opacity: 0.2 })).ok).toBe(false);
    expect((await overlays.updateOverlay(row.id, {})).ok).toBe(false);
  });

  it("getOverlay surfaces read errors as unavailable", async () => {
    const { overlays } = harness({ rows: null, readError: { message: "boom" } });
    const result = await overlays.getOverlay();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("boom");
  });
});
