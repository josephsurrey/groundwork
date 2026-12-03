import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import type {
  SupabaseAuthSession,
  SupabaseZoneInsert,
  SupabaseZoneRow,
} from "./supabase-client";
import type { SupabaseDataClient } from "./supabase";
import { createSupabaseData } from "./supabase";
import type { GroundworkConnectivity, GroundworkNewZone } from "./types";
import { ZONE_NAME_MAX_LENGTH } from "./zone-validation";

// gv-tester guard suite (F-045, 2026-12-03). The builder's three zone suites
// cover the acceptance criteria; this file pins the adversarial cases the
// builder's suites leave open, found during the F-045 testing pass:
//   - inclusive validation bounds (200-char name; ±90/±180 coordinates),
//   - returned-record copy isolation (the stub's shared-state promise),
//   - re-retire idempotence and the retired-zone edit contract (§7.17),
//   - villa kind immutability on the stub side (supabase side was pinned),
//   - offline getZone on the supabase adapter (the one offline gap),
//   - migration 0004's schema promises (AC 3 "schema inspection"): village_key
//     not null, kind/geometry checks, RLS on, and NO delete policy (§7.17).
// All assertions are on behavior or file text (text-only working agreement);
// no live database is touched (§7.13).

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** A small right triangle — the smallest valid zone polygon (§7.6). */
const POLYGON: GroundworkNewZone["points"] = [
  { lat: 51.4, lon: -0.1 },
  { lat: 51.41, lon: -0.1 },
  { lat: 51.4, lon: -0.09 },
];

const PIN: GroundworkNewZone["points"] = [{ lat: 51.42, lon: -0.11 }];

const PM = "pm@groundwork.test";

async function pmLayer(storage: StubStorage) {
  let tick = 0;
  const layer = await createStubData({
    storage,
    now: () => `2026-12-03T09:${String(tick++).padStart(2, "0")}:00.000Z`,
  });
  const signedIn = await layer.auth.signIn(PM, STUB_FIXTURE_PASSWORD);
  if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
  return layer;
}

describe("zone validation bounds (gv-tester, F-045)", () => {
  it("accepts a name of exactly ZONE_NAME_MAX_LENGTH characters (inclusive bound)", async () => {
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "z".repeat(ZONE_NAME_MAX_LENGTH),
      points: POLYGON,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.zone.name).toHaveLength(ZONE_NAME_MAX_LENGTH);
  });

  it("accepts coordinates exactly on the ±90/±180 extremes (inclusive bounds)", async () => {
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "Extreme corners",
      points: [
        { lat: 90, lon: 180 },
        { lat: -90, lon: -180 },
        { lat: 0, lon: 0 },
      ],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.zone.points).toEqual([
      { lat: 90, lon: 180 },
      { lat: -90, lon: -180 },
      { lat: 0, lon: 0 },
    ]);
  });
});

describe("stub zones shared-state guard (gv-tester, F-045)", () => {
  it("returned records are copies: mutating them does not affect stored state", async () => {
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    created.zone.name = "mutated";
    created.zone.points.push({ lat: 99, lon: 99 });
    created.zone.points[0]!.lat = 99;
    created.zone.retired = true;
    const byId = await layer.zones.getZone(created.zone.id);
    expect(byId.ok).toBe(true);
    if (!byId.ok) return;
    expect(byId.zone.name).toBe("Rose garden");
    expect(byId.zone.points).toEqual(POLYGON);
    expect(byId.zone.retired).toBe(false);
    // The same isolation holds for listed records.
    const listed = await layer.zones.listActiveZones();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    listed.zones[0]!.points[1]!.lon = 99;
    const again = await layer.zones.getZone(created.zone.id);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.zone.points[1]!.lon).toBe(-0.1);
  });

  it("re-retiring a retired zone succeeds without destroying data (§7.17 idempotence)", async () => {
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "Old orchard",
      points: POLYGON,
    });
    if (!created.ok) throw new Error("createZone refused a valid zone");
    const first = await layer.zones.retireZone(created.zone.id);
    expect(first.ok).toBe(true);
    const second = await layer.zones.retireZone(created.zone.id);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.zone.retired).toBe(true);
    expect(second.zone.points).toEqual(POLYGON);
    await expect(layer.zones.listActiveZones()).resolves.toEqual({
      ok: true,
      zones: [],
    });
    const byId = await layer.zones.getZone(created.zone.id);
    expect(byId.ok).toBe(true);
  });

  it("editing a retired zone stays possible and is audited (documented contract)", async () => {
    // §7.17 for zones means: the record survives with audit fields — the
    // seam has no zone event log, so editedBy/editedAt is the visible trail.
    // This test pins that an edit on a retired zone is accepted and audited;
    // if the PM wants retired zones frozen instead, this is the test to flip.
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "villa",
      name: "Villa 4",
      points: PIN,
    });
    if (!created.ok) throw new Error("createZone refused a valid villa");
    await layer.zones.retireZone(created.zone.id);
    const edited = await layer.zones.updateZone(created.zone.id, {
      name: "Villa 4 (renamed after retire)",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.zone.retired).toBe(true);
    expect(edited.zone.name).toBe("Villa 4 (renamed after retire)");
    expect(edited.zone.editedBy).toBe(PM);
  });

  it("a villa record's geometry cannot be edited into a polygon (kind is immutable)", async () => {
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "villa",
      name: "Villa 4",
      points: PIN,
    });
    if (!created.ok) throw new Error("createZone refused a valid villa");
    await expect(
      layer.zones.updateZone(created.zone.id, { points: POLYGON }),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-input",
      message: "A villa is marked with exactly one pin",
    });
  });

  it("zone ids are trimmed on lookup", async () => {
    const layer = await pmLayer(fakeStorage());
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
    });
    if (!created.ok) throw new Error("createZone refused a valid zone");
    const byId = await layer.zones.getZone(`  ${created.zone.id}  `);
    expect(byId.ok).toBe(true);
    if (!byId.ok) return;
    expect(byId.zone.id).toBe(created.zone.id);
  });
});

/** Deterministic manual connectivity (zones stay online-managed, F-045). */
function manualConnectivity(online: boolean): GroundworkConnectivity & {
  setOnline(next: boolean): void;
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
  } = {},
) {
  const getSession = vi.fn(() =>
    Promise.resolve({ data: { session: options.session ?? null }, error: null }),
  );
  const zoneInsert = vi.fn<(row: SupabaseZoneInsert) => Promise<{ error: null }>>(
    () => Promise.resolve({ error: null }),
  );
  const zonesSelectResult = { data: options.zoneRows ?? null, error: null };
  const zonesSelectQuery = {
    eq: vi.fn(() => zonesSelectQuery),
    order: vi.fn(() => zonesSelectQuery),
    then: (onFulfilled?: (value: typeof zonesSelectResult) => unknown) =>
      Promise.resolve(zonesSelectResult).then(onFulfilled),
  };
  const zonesSelect = vi.fn(() => zonesSelectQuery);
  const from = vi.fn((table: string) =>
    table === "zones"
      ? { insert: zoneInsert, select: zonesSelect }
      : { insert: vi.fn(), select: vi.fn() },
  );
  const client = {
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
  return { client, createClient: vi.fn(() => client), from, zoneInsert };
}

function pmSession(): SupabaseAuthSession {
  // app_metadata.role is the authoritative role source (F-003 amendment).
  return {
    user: {
      email: PM,
      app_metadata: { role: "property-manager" },
      user_metadata: { role: "gardening-team" },
    },
  };
}

const ZONE_ID = "22222222-2222-2222-2222-222222222222";

function zoneRow(overrides: Partial<SupabaseZoneRow> = {}): SupabaseZoneRow {
  return {
    id: ZONE_ID,
    village_key: "default",
    kind: "zone",
    name: "Rose garden",
    points: POLYGON,
    created_by: PM,
    created_at: "2026-12-03T09:00:00.000Z",
    edited_by: null,
    edited_at: null,
    retired: false,
    ...overrides,
  };
}

describe("supabase zones adapter guards (gv-tester, F-045)", () => {
  it("getZone offline is refused up front as unavailable, with no request", async () => {
    const mock = mockClient({ session: pmSession(), zoneRows: [zoneRow()] });
    const layer = createSupabaseData(
      { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "anon-key" },
      { createClient: mock.createClient, connectivity: manualConnectivity(false) },
    );
    await expect(layer.zones.getZone(ZONE_ID)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Zones are unavailable offline",
    });
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("accepts a name of exactly ZONE_NAME_MAX_LENGTH characters (inclusive bound)", async () => {
    const mock = mockClient({ session: pmSession() });
    const layer = createSupabaseData(
      { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "anon-key" },
      { createClient: mock.createClient, connectivity: manualConnectivity(true) },
    );
    const result = await layer.zones.createZone({
      kind: "zone",
      name: "z".repeat(ZONE_NAME_MAX_LENGTH),
      points: POLYGON,
    });
    expect(result.ok).toBe(true);
    expect(mock.zoneInsert).toHaveBeenCalledTimes(1);
    const row = mock.zoneInsert.mock.calls[0]?.[0] as SupabaseZoneInsert;
    expect(row.name).toHaveLength(ZONE_NAME_MAX_LENGTH);
  });
});

describe("migration 0004 guard (gv-tester, F-045 — AC 3 schema inspection)", () => {
  const sql = (): string =>
    readFileSync(
      new URL("../../supabase/migrations/0004_zones.sql", import.meta.url),
      "utf8",
    );

  it("carries the village key on every row as a not-null column (§7.15)", () => {
    expect(sql()).toMatch(/create table public\.zones/);
    expect(sql()).toMatch(/village_key text not null/);
  });

  it("pins the kind and geometry-by-kind checks at the table level", () => {
    const text = sql();
    expect(text).toMatch(/kind text not null\s+check \(kind in \('zone', 'villa'\)\)/);
    expect(text).toMatch(/jsonb_typeof\(points\) = 'array'/);
    expect(text).toMatch(
      /zones_kind_geometry check \(\s*\(kind = 'zone' and jsonb_array_length\(points\) >= 3\)\s+or \(kind = 'villa' and jsonb_array_length\(points\) = 1\)\s*\)/,
    );
  });

  it("enables RLS and ships NO delete policy for zones (§7.17 correct-forward)", () => {
    const text = sql();
    expect(text).toMatch(/alter table public\.zones enable row level security/);
    expect(text).toMatch(/on public\.zones for select/);
    expect(text).toMatch(/on public\.zones for insert/);
    expect(text).toMatch(/on public\.zones for update/);
    expect(text).not.toMatch(/on public\.zones for delete/);
    expect(text).not.toMatch(/drop table/);
  });

  it("stays additive-only: nothing on the existing tables is altered or dropped", () => {
    const text = sql();
    expect(text).not.toMatch(/alter table public\.tasks/);
    expect(text).not.toMatch(/alter table public\.task_events/);
    expect(text).not.toMatch(/drop /);
  });
});
