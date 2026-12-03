import { beforeEach, describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import type { GroundworkNewZone } from "./types";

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

describe("stub zones (F-045)", () => {
  let storage: StubStorage;

  beforeEach(() => {
    storage = fakeStorage();
  });

  /** Layer with a deterministic clock (one second per call). */
  async function layerWithClock() {
    let tick = 0;
    return createStubData({
      storage,
      now: () => `2026-12-03T09:${String(tick++).padStart(2, "0")}:00.000Z`,
    });
  }

  async function signInAs(
    layer: Awaited<ReturnType<typeof layerWithClock>>,
    email: string,
  ) {
    const signedIn = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedIn.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  async function createdZoneId(
    layer: Awaited<ReturnType<typeof layerWithClock>>,
  ) {
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
    });
    if (!created.ok) throw new Error("createZone refused a valid zone");
    return created.zone.id;
  }

  const PM = "pm@groundwork.test";
  const GARDENER = "gardener@groundwork.test";

  it("the PM creates a zone polygon: village key stamped, audit fields set (AC 3)", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const created = await layer.zones.createZone({
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.zone).toMatchObject({
      villageKey: "default",
      kind: "zone",
      name: "Rose garden",
      points: POLYGON,
      createdBy: PM,
      createdAt: "2026-12-03T09:00:00.000Z",
      retired: false,
    });
    expect(created.zone.editedBy).toBeUndefined();
  });

  it("the PM creates a villa pin of exactly one point", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const created = await layer.zones.createZone({
      kind: "villa",
      name: "Villa 4",
      points: PIN,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.zone.kind).toBe("villa");
    expect(created.zone.points).toEqual(PIN);
  });

  it("a non-PM session's create/update/retire is rejected; reads stay open (AC 2)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    await expect(
      layer.zones.createZone({ kind: "zone", name: "Nope", points: POLYGON }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage zones",
    });
    // A readable zone to attempt the other two mutations against is drawn
    // by the PM through a second instance over the same storage — instead,
    // a non-PM sees not-found at most; the gate must fire before that.
    await expect(
      layer.zones.updateZone("zone-0001", { name: "Nope" }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage zones",
    });
    await expect(layer.zones.retireZone("zone-0001")).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage zones",
    });
    // Reads stay open to signed-in staff (an empty list is fine here).
    await expect(layer.zones.listActiveZones()).resolves.toEqual({
      ok: true,
      zones: [],
    });
  });

  it("signed-out callers are refused before validation on every method", async () => {
    const layer = await layerWithClock();
    await expect(
      layer.zones.createZone({ kind: "zone", name: "   ", points: [] }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to draw zones",
    });
    await expect(layer.zones.updateZone("zone-0001", {})).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to edit zones",
    });
    await expect(layer.zones.retireZone("zone-0001")).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to manage zones",
    });
    await expect(layer.zones.listActiveZones()).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see zones",
    });
    await expect(layer.zones.getZone("zone-0001")).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see zones",
    });
  });

  it("invalid records are rejected at the seam with a clear error (AC 5)", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    await expect(
      layer.zones.createZone({
        kind: "zone",
        name: "Too small",
        points: POLYGON.slice(0, 2),
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-input",
      message: "A zone needs at least 3 points",
    });
    await expect(
      layer.zones.createZone({
        kind: "villa",
        name: "Villa 4",
        points: [],
      }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    await expect(
      layer.zones.createZone({
        kind: "zone",
        name: "",
        points: POLYGON,
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-input",
      message: "Enter a zone name",
    });
  });

  it("the PM edits a zone's name and geometry; the edit is audited (AC 1, §7.6)", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await createdZoneId(layer);
    const updated = await layer.zones.updateZone(id, {
      name: "Rose garden (extended)",
      points: [...POLYGON, { lat: 51.39, lon: -0.1 }],
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.zone.name).toBe("Rose garden (extended)");
    expect(updated.zone.points).toHaveLength(4);
    expect(updated.zone.editedBy).toBe(PM);
    expect(updated.zone.editedAt).toBe("2026-12-03T09:01:00.000Z");
  });

  it("a 2-point polygon edit is rejected, and an empty edit says so", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await createdZoneId(layer);
    await expect(
      layer.zones.updateZone(id, { points: POLYGON.slice(0, 2) }),
    ).resolves.toEqual({
      ok: false,
      reason: "invalid-input",
      message: "A zone needs at least 3 points",
    });
    await expect(layer.zones.updateZone(id, {})).resolves.toEqual({
      ok: false,
      reason: "invalid-input",
      message: "Nothing to change",
    });
  });

  it("unknown zone ids return not-found for update and retire", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    await expect(layer.zones.updateZone("zone-9999", { name: "x" })).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No zone found for this id",
    });
    await expect(layer.zones.retireZone("zone-9999")).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No zone found for this id",
    });
    await expect(layer.zones.getZone("zone-9999")).resolves.toEqual({
      ok: false,
      reason: "not-found",
      message: "No zone found for this id",
    });
  });

  it("soft-retire: out of the active list, resolvable by id, nothing destroyed (AC 4)", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await createdZoneId(layer);
    const retired = await layer.zones.retireZone(id);
    expect(retired.ok).toBe(true);
    if (!retired.ok) return;
    expect(retired.zone.retired).toBe(true);
    expect(retired.zone.name).toBe("Rose garden");
    expect(retired.zone.points).toEqual(POLYGON);
    // Out of the active listing…
    await expect(layer.zones.listActiveZones()).resolves.toEqual({
      ok: true,
      zones: [],
    });
    // …but still resolvable by id, with its data intact (§7.17).
    const byId = await layer.zones.getZone(id);
    expect(byId.ok).toBe(true);
    if (!byId.ok) return;
    expect(byId.zone.retired).toBe(true);
    expect(byId.zone.points).toEqual(POLYGON);
    expect(byId.zone.createdBy).toBe(PM);
  });

  it("listActiveZones returns only active zones of the village, name-ordered", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    await layer.zones.createZone({ kind: "zone", name: "Orchard", points: POLYGON });
    await layer.zones.createZone({ kind: "villa", name: "Villa 4", points: PIN });
    await layer.zones.createZone({ kind: "zone", name: "Annex lawn", points: POLYGON });
    const retiredId = await createdZoneId(layer);
    await layer.zones.retireZone(retiredId);
    const listed = await layer.zones.listActiveZones();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.zones.map((zone) => zone.name)).toEqual([
      "Annex lawn",
      "Orchard",
      "Villa 4",
    ]);
  });
});
