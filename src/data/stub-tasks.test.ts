import { beforeEach, describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkNewTask } from "./types";

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

// Task capture/listing suites, split from data/stub.test.ts along the task
// seam (F-059, PROP-39); suites moved verbatim (storage injected, node env).
describe("stub tasks (F-007)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  /** Signed-in gardener fixture + optional deterministic clock. */
  async function signedInLayer(now: () => string = () => new Date().toISOString()) {
    const layer = createStubData({ storage, now });
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture gardener sign-in failed");
    return layer;
  }

  const TASK_INPUT = {
    description: "Trim the hedge by villa 4",
    location: { source: "gps" as const, lat: 51.4, lon: -0.1 },
    resident: { unit: "Villa 4", luminRef: "LUM-123" },
  };

  it("starts with zero tasks", async () => {
    const layer = await signedInLayer();
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("captures a task and returns it from listRecentTasks (round-trip)", async () => {
    const layer = await signedInLayer(() => "2026-11-30T09:00:00.000Z");
    const created = await layer.tasks.createTask({
      ...TASK_INPUT,
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "hedge.jpg", mime: "image/jpeg" },
      ],
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    expect(created.task).toEqual({
      id: "task-0001",
      villageKey: "default",
      description: "Trim the hedge by villa 4",
      photoRefs: ["data:image/jpeg;base64,AQID"],
      location: { source: "gps", lat: 51.4, lon: -0.1 },
      status: "new",
      resident: { unit: "Villa 4", luminRef: "LUM-123" },
      createdBy: "gardener@groundwork.test",
      createdAt: "2026-11-30T09:00:00.000Z",
    });
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [created.task],
    });
  });

  it("captures a text-only task: no photos, location defaults to source none", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({ description: "Sweep the path" });
    if (!created.ok) throw new Error("createTask refused a text-only task");
    expect(created.task.photoRefs).toEqual([]);
    expect(created.task.location).toEqual({ source: "none" });
    expect(created.task.resident).toBeUndefined();
    expect(created.task.createdBy).toBe("gardener@groundwork.test");
  });

  it("refuses to create or list when signed out", async () => {
    const layer = createStubData({ storage });
    await expect(layer.tasks.createTask(TASK_INPUT)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to capture tasks",
    });
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see recent tasks",
    });
  });

  it("refuses again after sign-out (the persisted session is gone)", async () => {
    const layer = await signedInLayer();
    await layer.auth.signOut();
    await expect(layer.tasks.createTask(TASK_INPUT)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    await expect(layer.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
  });

  it("refuses the same invalid input as the supabase adapter", async () => {
    const layer = await signedInLayer();
    const refusals: Array<[GroundworkNewTask, string]> = [
      [{ description: "   " }, "Describe the task"],
      [{ description: "a".repeat(2001) }, "Describe the task in 2000 characters or fewer"],
      [
        {
          description: "x",
          photos: [
            { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
            { bytes: new Uint8Array([1]), filename: "b.jpg", mime: "image/jpeg" },
            { bytes: new Uint8Array([1]), filename: "c.jpg", mime: "image/jpeg" },
          ],
        },
        "Attach at most 2 photos",
      ],
      [
        {
          description: "x",
          photos: [{ bytes: new Uint8Array([1]), filename: "a.gif", mime: "image/gif" }],
        },
        "Photos must be JPEG, PNG, or WebP",
      ],
      [
        { description: "x", location: { source: "manual", note: "n".repeat(501) } },
        "Keep the location note within 500 characters",
      ],
      [
        { description: "x", resident: { unit: "u".repeat(201) } },
        "Keep the resident unit within 200 characters",
      ],
    ];
    for (const [badInput, message] of refusals) {
      const result = await layer.tasks.createTask(badInput);
      expect(result).toMatchObject({ ok: false, reason: "invalid-input", message });
    }
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("scopes the list to the village key (§7.15 phase 1: one village)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask(TASK_INPUT);
    if (!created.ok) throw new Error("createTask refused a valid task");
    const listed = await layer.tasks.listRecentTasks(10);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks).toHaveLength(1);
    expect(listed.tasks[0].villageKey).toBe(DEFAULT_VILLAGE_KEY);
  });

  it("lists newest-first and respects the limit", async () => {
    let tick = 0;
    const layer = await signedInLayer(
      () => `2026-11-30T09:0${tick++}:00.000Z`,
    );
    for (const description of ["first", "second", "third"]) {
      await layer.tasks.createTask({ description });
    }
    const two = await layer.tasks.listRecentTasks(2);
    if (!two.ok) throw new Error("listRecentTasks refused a valid list");
    expect(two.tasks.map((task) => task.description)).toEqual(["third", "second"]);
    const one = await layer.tasks.listRecentTasks(1);
    if (!one.ok) throw new Error("listRecentTasks refused a valid list");
    expect(one.tasks.map((task) => task.description)).toEqual(["third"]);
    await expect(layer.tasks.listRecentTasks(0)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("breaks same-createdAt ties newest-created-first", async () => {
    const layer = await signedInLayer(() => "2026-11-30T09:00:00.000Z");
    for (const description of ["first", "second", "third"]) {
      await layer.tasks.createTask({ description });
    }
    const listed = await layer.tasks.listRecentTasks(10);
    if (!listed.ok) throw new Error("listRecentTasks refused a valid list");
    expect(listed.tasks.map((task) => task.id)).toEqual([
      "task-0003",
      "task-0002",
      "task-0001",
    ]);
  });

  it("does not persist tasks across stub instances (in-memory by design)", async () => {
    const layer = await signedInLayer();
    await layer.tasks.createTask(TASK_INPUT);
    const later = await signedInLayer();
    await expect(later.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("returns copies: mutating a listed task does not affect stored state", async () => {
    const layer = await signedInLayer();
    await layer.tasks.createTask(TASK_INPUT);
    const first = await layer.tasks.listRecentTasks(10);
    if (!first.ok) throw new Error("listRecentTasks refused a valid list");
    first.tasks[0].description = "mutated";
    first.tasks[0].photoRefs.push("mutated");
    const second = await layer.tasks.listRecentTasks(10);
    if (!second.ok) throw new Error("listRecentTasks refused a valid list");
    expect(second.tasks[0].description).toBe("Trim the hedge by villa 4");
    expect(second.tasks[0].photoRefs).toHaveLength(0);
  });
});

describe("stub tasks — boundaries (gv-tester, F-007)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  async function signedInLayer(now: () => string = () => new Date().toISOString()) {
    const layer = createStubData({ storage, now });
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture gardener sign-in failed");
    return layer;
  }

  it("accepts a description of exactly 2000 characters and refuses 2001", async () => {
    const layer = await signedInLayer();
    const atCap = await layer.tasks.createTask({
      description: "a".repeat(2000),
    });
    expect(atCap).toMatchObject({ ok: true });
    if (atCap.ok) {
      expect(atCap.task.description).toHaveLength(2000);
    }
    await expect(
      layer.tasks.createTask({ description: "a".repeat(2001) }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Describe the task in 2000 characters or fewer",
    });
  });

  it("accepts exactly 2 photos (boundary) and stores both refs", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "two photos",
      photos: [
        { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
        { bytes: new Uint8Array([2]), filename: "b.png", mime: "image/png" },
      ],
    });
    if (!created.ok) throw new Error("createTask refused two valid photos");
    expect(created.task.photoRefs).toEqual([
      "data:image/jpeg;base64,AQ==",
      "data:image/png;base64,Ag==",
    ]);
  });

  it("accepts a location note of exactly 500 characters (boundary)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "x",
      location: { source: "manual", note: "n".repeat(500) },
    });
    if (!created.ok) throw new Error("createTask refused a 500-char note");
    expect(created.task.location.note).toHaveLength(500);
  });

  it("refuses non-finite lat/lon/accuracyM values", async () => {
    const layer = await signedInLayer();
    for (const location of [
      { source: "gps" as const, lat: Number.NaN, lon: 0 },
      { source: "gps" as const, lat: 0, lon: Number.POSITIVE_INFINITY },
      { source: "gps" as const, accuracyM: Number.NaN },
    ]) {
      await expect(
        layer.tasks.createTask({ description: "x", location }),
      ).resolves.toMatchObject({
        ok: false,
        reason: "invalid-input",
        message: "Enter a valid location",
      });
    }
    // Nothing was persisted by the refused creates.
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("refuses out-of-range lat/lon bounds (F-010)", async () => {
    const layer = await signedInLayer();
    for (const location of [
      { source: "gps" as const, lat: 90.000001, lon: 0 },
      { source: "gps" as const, lat: -90.000001, lon: 0 },
      { source: "gps" as const, lat: 0, lon: 180.000001 },
      { source: "gps" as const, lat: 0, lon: -180.000001 },
    ]) {
      await expect(
        layer.tasks.createTask({ description: "x", location }),
      ).resolves.toMatchObject({
        ok: false,
        reason: "invalid-input",
        message: "Enter a valid location",
      });
    }
    // Nothing was persisted by the refused creates.
    await expect(layer.tasks.listRecentTasks(10)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
  });

  it("accepts the exact lat/lon bounds and a GPS fix with a note together (F-010)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "x",
      location: {
        source: "gps",
        lat: 90,
        lon: 180,
        accuracyM: 0,
        note: "north pole, far side",
      },
    });
    if (!created.ok) throw new Error("createTask refused exact-bound coords");
    expect(created.task.location).toEqual({
      source: "gps",
      lat: 90,
      lon: 180,
      accuracyM: 0,
      note: "north pole, far side",
    });
  });

  it("accepts resident fields of exactly 200 characters (boundary)", async () => {
    const layer = await signedInLayer();
    const created = await layer.tasks.createTask({
      description: "x",
      resident: { unit: "u".repeat(200), luminRef: "L".repeat(200) },
    });
    if (!created.ok) throw new Error("createTask refused 200-char fields");
    expect(created.task.resident?.unit).toHaveLength(200);
    expect(created.task.resident?.luminRef).toHaveLength(200);
  });

  it("treats negative, NaN, and fractional limits sanely (no crash, sane bounds)", async () => {
    const layer = await signedInLayer();
    await layer.tasks.createTask({ description: "x" });
    // Negative and NaN limits collapse to an empty list.
    await expect(layer.tasks.listRecentTasks(-1)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
    await expect(layer.tasks.listRecentTasks(Number.NaN)).resolves.toEqual({
      ok: true,
      tasks: [],
    });
    // A fractional limit floors (1.9 -> 1 task); the app never sends one,
    // but the seam must not return an unbounded list for it.
    const fractional = await layer.tasks.listRecentTasks(1.9);
    expect(fractional.ok).toBe(true);
    if (fractional.ok) {
      expect(fractional.tasks).toHaveLength(1);
    }
  });

  it("refuses signed-out callers before validation (unauthorized wins over invalid-input)", async () => {
    const layer = createStubData({ storage });
    await expect(
      layer.tasks.createTask({ description: "   " }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to capture tasks",
    });
  });
});
