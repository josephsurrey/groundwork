import { describe, expect, it, vi } from "vitest";
import type {
  SupabaseAuthSession,
  SupabaseZoneInsert,
  SupabaseZoneRow,
  SupabaseZonesSelectQuery,
  SupabaseZonesUpdateQuery,
} from "./supabase-client";
import type { SupabaseDataClient } from "./supabase";
import { createSupabaseData } from "./supabase";
import type { GroundworkConnectivity } from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

/** Deterministic manual connectivity (zones stay online-managed, F-045). */
function manualConnectivity(online: boolean): GroundworkConnectivity & {
  setOnline(online: boolean): void;
} {
  let state = online;
  return {
    get online() {
      return state;
    },
    setOnline(next: boolean) {
      state = next;
    },
    onChange: () => () => {},
  };
}

/** Deterministic mock client (no network) with zones-table mocks. */
function mockClient(
  options: {
    session?: SupabaseAuthSession | null;
    zoneRows?: SupabaseZoneRow[] | null;
    zoneSelectError?: { message: string } | null;
    zoneInsertError?: { message: string } | null;
    zoneUpdateError?: { message: string } | null;
  } = {},
) {
  const getSession = vi.fn(() =>
    Promise.resolve({
      data: { session: options.session ?? null },
      error: null,
    }),
  );
  const zoneInsert = vi.fn<(row: SupabaseZoneInsert) => Promise<{
    error: { message: string } | null;
  }>>(() =>
    Promise.resolve({ error: options.zoneInsertError ?? null }),
  );
  const zonesSelectResult = {
    data: options.zoneRows ?? null,
    error: options.zoneSelectError ?? null,
  };
  type ZonesEqFn = (
    column: string,
    value: string | boolean,
  ) => SupabaseZonesSelectQuery;
  type ZonesOrderFn = (
    column: string,
    options: { ascending?: boolean },
  ) => SupabaseZonesSelectQuery;
  const zonesEq = vi.fn<ZonesEqFn>(() => zonesSelectQuery);
  const zonesOrder = vi.fn<ZonesOrderFn>(() => zonesSelectQuery);
  const zonesSelectQuery: SupabaseZonesSelectQuery = {
    eq: zonesEq,
    order: zonesOrder,
    then: (onFulfilled, onRejected) =>
      Promise.resolve(zonesSelectResult).then(onFulfilled, onRejected),
  };
  const zonesSelect = vi.fn(() => zonesSelectQuery);
  type ZoneUpdateFn = (
    row: Partial<SupabaseZoneInsert>,
  ) => SupabaseZonesUpdateQuery;
  const zoneUpdateResult = { error: options.zoneUpdateError ?? null };
  const zonesUpdateQuery: SupabaseZonesUpdateQuery = {
    eq: vi.fn(() => zonesUpdateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(zoneUpdateResult).then(onFulfilled, onRejected),
  };
  const zoneUpdate = vi.fn<ZoneUpdateFn>(() => zonesUpdateQuery);
  const from = vi.fn((table: string) =>
    table === "zones"
      ? { insert: zoneInsert, select: zonesSelect, update: zoneUpdate }
      : // task_events/tasks slices: unused by the zones seam (zones stay
        // online-managed — nothing rides the outbox).
        {
          insert: vi.fn(() => Promise.resolve({ error: null })),
          select: vi.fn(() => {
            throw new Error("unexpected tasks read");
          }),
          update: vi.fn(),
        },
  );
  const client: SupabaseDataClient = {
    auth: {
      signInWithPassword: vi.fn(),
      signOut: vi.fn(),
      getSession,
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: vi.fn() },
  };
  return {
    client,
    createClient: vi.fn(() => client),
    zoneInsert,
    zonesSelect,
    zonesSelectQuery,
    zonesEq,
    zonesOrder,
    zoneUpdate,
    zonesUpdateQuery,
    from,
    getSession,
  };
}

function pmSession(): SupabaseAuthSession {
  // app_metadata.role is the authoritative role source (F-003 amendment,
  // 2026-11-30); user_metadata is display-only.
  return {
    user: {
      email: "pm@groundwork.test",
      app_metadata: { role: "property-manager" },
      user_metadata: { display_name: "Pat Manager", role: "gardening-team" },
    },
  };
}

function gardenerSession(): SupabaseAuthSession {
  return {
    user: {
      email: "gardener@groundwork.test",
      app_metadata: { role: "gardening-team" },
    },
  };
}

const ZONE_ID = "22222222-2222-2222-2222-222222222222";

/** A zones row as migration 0004 stores it (F-045). */
function zoneRow(overrides: Partial<SupabaseZoneRow> = {}): SupabaseZoneRow {
  return {
    id: ZONE_ID,
    village_key: DEFAULT_VILLAGE_KEY,
    kind: "zone",
    name: "Rose garden",
    points: [
      { lat: 51.4, lon: -0.1 },
      { lat: 51.41, lon: -0.1 },
      { lat: 51.4, lon: -0.09 },
    ],
    created_by: "pm@groundwork.test",
    created_at: "2026-12-03T09:00:00.000Z",
    edited_by: null,
    edited_at: null,
    retired: false,
    ...overrides,
  };
}

const POLYGON: SupabaseZoneInsert["points"] = [
  { lat: 51.4, lon: -0.1 },
  { lat: 51.41, lon: -0.1 },
  { lat: 51.4, lon: -0.09 },
];

describe("supabase zones adapter (F-045, mocked client)", () => {
  function signedInLayer(
    session: SupabaseAuthSession | null,
    options: Parameters<typeof mockClient>[0] = {},
    online = true,
  ) {
    const mock = mockClient({ session, ...options });
    const layer = createSupabaseData(CONFIG, {
      createClient: mock.createClient,
      connectivity: manualConnectivity(online),
    });
    return { layer, mock };
  }

  it("the PM creates a zone polygon: village-scoped row with audit fields (AC 1, AC 3)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const result = await layer.zones.createZone({
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.zoneInsert).toHaveBeenCalledTimes(1);
    const row = mock.zoneInsert.mock.calls[0]?.[0] as SupabaseZoneInsert;
    expect(row).toMatchObject({
      village_key: "default",
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
      created_by: "pm@groundwork.test",
      edited_by: null,
      edited_at: null,
      retired: false,
    });
    expect(result.zone).toMatchObject({
      id: row.id,
      villageKey: "default",
      kind: "zone",
      name: "Rose garden",
      retired: false,
    });
  });

  it("a non-PM session's create/update/retire is rejected before any request (AC 2)", async () => {
    const { layer, mock } = signedInLayer(gardenerSession());
    await expect(
      layer.zones.createZone({ kind: "zone", name: "Nope", points: POLYGON }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage zones",
    });
    await expect(
      layer.zones.updateZone(ZONE_ID, { name: "Nope" }),
    ).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
    await expect(layer.zones.retireZone(ZONE_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(mock.zoneInsert).not.toHaveBeenCalled();
    expect(mock.zoneUpdate).not.toHaveBeenCalled();
    // Reads stay open to signed-in staff.
    await expect(layer.zones.listActiveZones()).resolves.toEqual({
      ok: true,
      zones: [],
    });
  });

  it("signed-out callers are refused on every method", async () => {
    const { layer, mock } = signedInLayer(null);
    await expect(
      layer.zones.createZone({ kind: "zone", name: "x", points: POLYGON }),
    ).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
    await expect(layer.zones.listActiveZones()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(mock.zoneInsert).not.toHaveBeenCalled();
  });

  it("listActiveZones reads the village's non-retired zones, name-ordered (AC 1)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      zoneRows: [
        zoneRow({ name: "Annex lawn" }),
        zoneRow({ id: "33333333-3333-3333-3333-333333333333", name: "Orchard" }),
      ],
    });
    const result = await layer.zones.listActiveZones();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.zones.map((zone) => zone.name)).toEqual(["Annex lawn", "Orchard"]);
    const eqCalls = mock.zonesEq.mock.calls;
    expect(eqCalls).toContainEqual(["village_key", "default"]);
    expect(eqCalls).toContainEqual(["retired", false]);
    expect(mock.zonesOrder).toHaveBeenCalledWith("name", {
      ascending: true,
    });
  });

  it("a select error surfaces as unavailable", async () => {
    const { layer } = signedInLayer(pmSession(), {
      zoneSelectError: { message: "boom" },
    });
    await expect(layer.zones.listActiveZones()).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not load zones: boom",
    });
  });

  it("getZone resolves retired zones too (history stays inspectable, AC 4)", async () => {
    const { layer } = signedInLayer(pmSession(), {
      zoneRows: [
        zoneRow({ retired: true, edited_by: "pm@groundwork.test", edited_at: "2026-12-03T10:00:00.000Z" }),
      ],
    });
    const result = await layer.zones.getZone(ZONE_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.zone.retired).toBe(true);
    expect(result.zone.editedBy).toBe("pm@groundwork.test");
  });

  it("getZone reports not-found for an unknown id", async () => {
    const { layer } = signedInLayer(pmSession(), { zoneRows: [] });
    await expect(layer.zones.getZone(ZONE_ID)).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No zone found for this id",
    });
  });

  it("the PM updates name and geometry; the edit is audited (AC 1, §7.6)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      zoneRows: [zoneRow()],
    });
    const result = await layer.zones.updateZone(ZONE_ID, {
      name: "Rose garden (extended)",
      points: [...POLYGON, { lat: 51.39, lon: -0.1 }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.zoneUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Rose garden (extended)",
        points: [...POLYGON, { lat: 51.39, lon: -0.1 }],
        edited_by: "pm@groundwork.test",
      }),
    );
    expect(result.zone.name).toBe("Rose garden (extended)");
    expect(result.zone.editedBy).toBe("pm@groundwork.test");
  });

  it("an invalid edit is refused client-side without a request (AC 5)", async () => {
    // A 2-point "polygon" against a zone record is refused at the seam.
    const { layer: zoneLayer, mock: zoneMock } = signedInLayer(pmSession(), {
      zoneRows: [zoneRow()],
    });
    await expect(
      zoneLayer.zones.updateZone(ZONE_ID, { points: POLYGON.slice(0, 2) }),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-input",
      message: "A zone needs at least 3 points",
    });
    expect(zoneMock.zoneUpdate).not.toHaveBeenCalled();
    // A villa record's geometry stays a pin; a blank name is refused too.
    const { layer, mock } = signedInLayer(pmSession(), {
      zoneRows: [zoneRow({ kind: "villa", points: [{ lat: 51.4, lon: -0.1 }] })],
    });
    await expect(
      layer.zones.updateZone(ZONE_ID, { points: POLYGON }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    await expect(
      layer.zones.updateZone(ZONE_ID, { name: "   " }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    expect(mock.zoneUpdate).not.toHaveBeenCalled();
  });

  it("soft-retire writes the marker (never a delete) and keeps the row resolvable (AC 4)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      zoneRows: [zoneRow()],
    });
    const result = await layer.zones.retireZone(ZONE_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mock.zoneUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        retired: true,
        edited_by: "pm@groundwork.test",
      }),
    );
    expect(result.zone.retired).toBe(true);
    expect(result.zone.points).toEqual(POLYGON);
  });

  it("an unknown zone id refuses update and retire with not-found", async () => {
    const { layer, mock } = signedInLayer(pmSession(), { zoneRows: [] });
    await expect(layer.zones.updateZone(ZONE_ID, { name: "x" })).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No zone found for this id",
    });
    await expect(layer.zones.retireZone(ZONE_ID)).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No zone found for this id",
    });
    expect(mock.zoneUpdate).not.toHaveBeenCalled();
  });

  it("a transport error reading the zone surfaces as unavailable on every path", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {
      zoneSelectError: { message: "boom" },
    });
    await expect(layer.zones.getZone(ZONE_ID)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not read the zone: boom",
    });
    await expect(
      layer.zones.updateZone(ZONE_ID, { name: "x" }),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not read the zone: boom",
    });
    await expect(layer.zones.retireZone(ZONE_ID)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not read the zone: boom",
    });
    expect(mock.zoneUpdate).not.toHaveBeenCalled();
  });

  it("an update/insert failure surfaces as unavailable, nothing queued", async () => {
    const failing = signedInLayer(pmSession(), {
      zoneRows: [zoneRow()],
      zoneUpdateError: { message: "boom" },
    });
    await expect(
      failing.layer.zones.retireZone(ZONE_ID),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not save the zone: boom",
    });
    const insertFailing = signedInLayer(pmSession(), {
      zoneInsertError: { message: "boom" },
    });
    await expect(
      insertFailing.layer.zones.createZone({ kind: "zone", name: "x", points: POLYGON }),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not save the zone: boom",
    });
  });

  it("zones stay online-managed: offline attempts are refused up front (§7.9)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), {}, false);
    await expect(
      layer.zones.createZone({ kind: "zone", name: "Offline", points: POLYGON }),
    ).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Zones are managed online; reconnect to edit zones",
    });
    await expect(layer.zones.updateZone(ZONE_ID, { name: "x" })).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    await expect(layer.zones.retireZone(ZONE_ID)).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    await expect(layer.zones.listActiveZones()).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(mock.zoneInsert).not.toHaveBeenCalled();
    expect(mock.zoneUpdate).not.toHaveBeenCalled();
    expect(mock.from).not.toHaveBeenCalledWith("task_events");
  });
});
