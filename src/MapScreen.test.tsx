// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import MapScreen, { TILE_FALLBACK_TEXT } from "./MapScreen";
import { OVERLAY_MIME_MESSAGE } from "./data/overlay-types";
import type {
  GroundworkMapOverlay,
  GroundworkOverlays,
  GroundworkSession,
  GroundworkUser,
  GroundworkZone,
  GroundworkZones,
} from "./data/types";

/**
 * Leaflet is mocked wholesale: the unit suite asserts the component's DOM,
 * state machine, and seam calls — never Leaflet internals or pixels. The
 * double records the subscriptions MapScreen makes so tests can emit map
 * clicks and tile errors (the input simulation the spec allows).
 *
 * vi.mock factories may only reference vi.hoisted values (hoisting order),
 * so the shared recorder state lives there and tests cast at the read site.
 */
const leafletState = vi.hoisted(() => {
  const maps: unknown[] = [];
  const tileLayers: unknown[] = [];
  const layerGroups: unknown[] = [];
  const shapes: number[] = [];
  /** F-047: the image-overlay layers the screen creates, options recorded. */
  const imageOverlays: Array<{ options: unknown }> = [];
  return { maps, tileLayers, layerGroups, shapes, imageOverlays };
});

// The map taps below use React's act() directly (they update component
// state outside RTL's fireEvent), so the act environment flag is set here.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

type FakeHandler = (event: unknown) => void;

interface FakeEvented {
  on: (event: string, handler: FakeHandler) => void;
  emit: (event: string, event2: unknown) => void;
}

interface FakeMap extends FakeEvented {
  remove: () => void;
  removed: boolean;
  createPane: (name: string) => { style: Record<string, string> };
  getPane: (name: string) => { style: Record<string, string> } | null;
  getBounds: () => {
    getSouth: () => number;
    getWest: () => number;
    getNorth: () => number;
    getEast: () => number;
  };
  removeLayer: (layer: unknown) => void;
}

interface FakeLayer extends FakeEvented {
  addTo: () => FakeLayer;
}

interface FakeGroup extends FakeEvented {
  addTo: () => FakeGroup;
  clearLayers: () => void;
}

interface FakeShape extends FakeEvented {
  addTo: () => FakeShape;
}

vi.mock("leaflet", () => {
  function makeFakeEvented(): FakeEvented {
    const handlers = new Map<string, FakeHandler[]>();
    return {
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      emit(event, event2) {
        for (const handler of handlers.get(event) ?? []) handler(event2);
      },
    };
  }
  const makeMap = (): FakeMap => {
    const fake = makeFakeEvented();
    /** Custom panes (F-047): getPane resolves null until createPane. */
    const panes = new Map<string, { style: Record<string, string> }>();
    const map: FakeMap = {
      on: fake.on.bind(fake),
      emit: fake.emit.bind(fake),
      removed: false,
      remove: () => {
        map.removed = true;
      },
      createPane: (name: string) => {
        const pane = { style: {} as Record<string, string> };
        panes.set(name, pane);
        return pane;
      },
      getPane: (name: string) => panes.get(name) ?? null,
      getBounds: () => ({
        getSouth: () => -1,
        getWest: () => -1,
        getNorth: () => 1,
        getEast: () => 1,
      }),
      removeLayer: () => {},
    };
    leafletState.maps.push(map);
    return map;
  };
  return {
    default: {
      map: makeMap,
      tileLayer: () => {
        const fake = makeFakeEvented();
        const layer: FakeLayer = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => layer,
        };
        leafletState.tileLayers.push(layer);
        return layer;
      },
      layerGroup: () => {
        const fake = makeFakeEvented();
        const group: FakeGroup = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => group,
          clearLayers: () => {},
        };
        leafletState.layerGroups.push(group);
        return group;
      },
      polyline: (): FakeShape => {
        const fake = makeFakeEvented();
        const shape: FakeShape = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => shape,
        };
        leafletState.shapes.push(1);
        return shape;
      },
      polygon: (): FakeShape => {
        const fake = makeFakeEvented();
        const shape: FakeShape = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => shape,
        };
        leafletState.shapes.push(1);
        return shape;
      },
      circleMarker: (): FakeShape => {
        const fake = makeFakeEvented();
        const shape: FakeShape = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => shape,
        };
        leafletState.shapes.push(1);
        return shape;
      },
      // F-047: the overlay image layer — options (opacity/pane/interactive)
      // recorded so tests can assert the render state without pixels.
      imageOverlay: (_url: string, _bounds: unknown, options: unknown) => {
        const fake = makeFakeEvented();
        const layer: FakeLayer = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => layer,
        };
        leafletState.imageOverlays.push({ options });
        return layer;
      },
    },
  };
});

/** The latest fake map instance (MapScreen initializes it on mount). */
function latestMap(): FakeMap {
  const map = leafletState.maps.at(-1);
  if (map === undefined) throw new Error("no map created");
  return map as FakeMap;
}

/**
 * The "./data" singleton (MapScreen's default props) is mocked to inert
 * doubles: no unit test may touch the real data layer — every meaningful
 * seam is injected per render (zonesDouble / overlayDouble below).
 */
vi.mock("./data", () => ({
  data: {
    zones: {
      listActiveZones: async () => ({
        ok: false,
        reason: "unavailable",
        message: "no zones default in tests",
      }),
    },
    overlays: {
      getOverlay: async () => ({ ok: true, overlay: null }),
      uploadOverlay: async () => ({
        ok: false,
        reason: "unauthorized",
        message: "no overlays default in tests",
      }),
      updateOverlay: async () => ({
        ok: false,
        reason: "unauthorized",
        message: "no overlays default in tests",
      }),
    },
  },
}));

/** Deterministic zone fixtures (§7.6 shapes). */
function zoneFixture(overrides: Partial<GroundworkZone> = {}): GroundworkZone {
  return {
    id: "zone-0001",
    villageKey: "default",
    kind: "zone",
    name: "Rose garden",
    points: [
      { lat: -37.81, lon: 144.96 },
      { lat: -37.82, lon: 144.96 },
      { lat: -37.82, lon: 144.97 },
    ],
    createdBy: "pm@groundwork.test",
    createdAt: "2026-12-03T09:00:00.000Z",
    retired: false,
    ...overrides,
  };
}

function pmSession(): GroundworkSession {
  const user: GroundworkUser = {
    email: "pm@groundwork.test",
    displayName: "Property Manager",
    role: "property-manager",
    enabled: true,
  };
  return { user };
}

function staffSession(role: GroundworkUser["role"] = "gardening-team"): GroundworkSession {
  const user: GroundworkUser = {
    email: "gardener@groundwork.test",
    displayName: "Gardener",
    role,
    enabled: true,
  };
  return { user };
}

/** Zones seam double: records calls, answers from an in-memory list. */
function zonesDouble(
  initial: GroundworkZone[] = [],
): GroundworkZones & {
  created: Array<{ kind: string; name: string; points: unknown[] }>;
  updated: Array<{ id: string; update: unknown }>;
  retired: string[];
} {
  const zones = [...initial];
  const created: Array<{ kind: string; name: string; points: unknown[] }> = [];
  const updated: Array<{ id: string; update: unknown }> = [];
  const retired: string[] = [];
  return {
    created,
    updated,
    retired,
    async listActiveZones() {
      return {
        ok: true,
        zones: zones
          .filter((zone) => !zone.retired)
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
    async getZone(id) {
      const zone = zones.find((entry) => entry.id === id);
      return zone
        ? { ok: true, zone }
        : { ok: false, reason: "not-found", message: "No zone found for this id" };
    },
    async createZone(input) {
      created.push({ kind: input.kind, name: input.name, points: input.points });
      zones.push(
        zoneFixture({
          id: `zone-${String(zones.length + 1).padStart(4, "0")}`,
          ...input,
        }),
      );
      return { ok: true, zone: zones[zones.length - 1] };
    },
    async updateZone(id, update) {
      updated.push({ id, update });
      const zone = zones.find((entry) => entry.id === id);
      if (!zone) {
        return { ok: false, reason: "not-found", message: "No zone found for this id" };
      }
      if (update.name !== undefined) zone.name = update.name;
      if (update.points !== undefined) zone.points = update.points;
      return { ok: true, zone };
    },
    async retireZone(id) {
      retired.push(id);
      const zone = zones.find((entry) => entry.id === id);
      if (!zone) {
        return { ok: false, reason: "not-found", message: "No zone found for this id" };
      }
      zone.retired = true;
      return { ok: true, zone };
    },
  };
}

/** Simulates one map tap (the scripted-input path the spec allows). The
 * event shape matches Leaflet's (latlng.lat / latlng.lng). */
function tapMap(lat: number, lon: number) {
  act(() => {
    latestMap().emit("click", { latlng: { lat, lng: lon } });
  });
}

beforeEach(() => {
  leafletState.maps = [];
  leafletState.tileLayers = [];
  leafletState.layerGroups = [];
  leafletState.shapes = [];
  leafletState.imageOverlays = [];
});

afterEach(() => {
  cleanup();
});

describe("MapScreen (F-046)", () => {
  it("renders the map canvas, attribution text, and an empty zone list", async () => {
    render(<MapScreen session={pmSession()} zones={zonesDouble()} />);
    expect(screen.getByTestId("map-canvas")).toBeTruthy();
    const attribution = screen.getByTestId("map-attribution");
    expect(attribution.textContent).toContain("Esri");
    await waitFor(() =>
      expect(screen.getByTestId("zone-list-empty")).toBeTruthy(),
    );
  });

  it("lists active zones with name and kind (DOM-assertable, no pixels)", async () => {
    render(
      <MapScreen
        session={staffSession()}
        zones={zonesDouble([
          zoneFixture(),
          zoneFixture({
            id: "zone-0002",
            kind: "villa",
            name: "Villa 12",
            points: [{ lat: -37.83, lon: 144.98 }],
          }),
        ])}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("zone-list")).toBeTruthy());
    expect(screen.getByTestId("zone-row-zone-0001").textContent).toContain("Rose garden");
    expect(screen.getByTestId("zone-row-zone-0001").textContent).toContain("Kind: zone");
    expect(screen.getByTestId("zone-row-zone-0002").textContent).toContain("Villa 12");
    expect(screen.getByTestId("zone-row-zone-0002").textContent).toContain("Kind: villa");
  });

  it("hides draw/edit/retire controls from a non-PM session (AC 2)", async () => {
    render(
      <MapScreen session={staffSession()} zones={zonesDouble([zoneFixture()])} />,
    );
    await waitFor(() => expect(screen.getByTestId("zone-list")).toBeTruthy());
    expect(screen.queryByText("Draw zone")).toBeNull();
    expect(screen.queryByText("Place villa")).toBeNull();
    expect(screen.queryByTestId("map-edit-zone-0001")).toBeNull();
    expect(screen.queryByTestId("map-retire-zone-0001")).toBeNull();
  });

  it("shows draw/edit/retire controls to the PM (AC 2)", async () => {
    render(
      <MapScreen session={pmSession()} zones={zonesDouble([zoneFixture()])} />,
    );
    await waitFor(() => expect(screen.getByTestId("zone-list")).toBeTruthy());
    expect(screen.getByText("Draw zone")).toBeTruthy();
    expect(screen.getByText("Place villa")).toBeTruthy();
    expect(screen.getByTestId("map-edit-zone-0001")).toBeTruthy();
    expect(screen.getByTestId("map-retire-zone-0001")).toBeTruthy();
  });

  it("draws a polygon by taps, names it, and saves through the seam (AC 3)", async () => {
    const zones = zonesDouble();
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());

    fireEvent.click(screen.getByText("Draw zone"));
    expect(screen.getByTestId("map-point-count").textContent).toBe("0");

    tapMap(-37.81, 144.96);
    tapMap(-37.82, 144.96);
    tapMap(-37.82, 144.97);
    expect(screen.getByTestId("map-point-count").textContent).toBe("3");

    const finish = screen.getByTestId("map-finish-draw") as HTMLButtonElement;
    expect(finish.disabled).toBe(false);
    fireEvent.click(finish);

    fireEvent.change(screen.getByTestId("map-name-input"), {
      target: { value: "Rose garden" },
    });
    fireEvent.click(screen.getByTestId("map-save-new"));

    await waitFor(() => expect(screen.getByTestId("map-confirmation")).toBeTruthy());
    expect(screen.getByTestId("map-confirmation").textContent).toBe("Zone saved");
    expect(zones.created).toEqual([
      {
        kind: "zone",
        name: "Rose garden",
        points: [
          { lat: -37.81, lon: 144.96 },
          { lat: -37.82, lon: 144.96 },
          { lat: -37.82, lon: 144.97 },
        ],
      },
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("zone-row-zone-0001")).toBeTruthy(),
    );
  });

  it("keeps Finish drawing disabled until the polygon has 3 points", async () => {
    render(<MapScreen session={pmSession()} zones={zonesDouble()} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());
    fireEvent.click(screen.getByText("Draw zone"));
    tapMap(-37.81, 144.96);
    tapMap(-37.82, 144.96);
    expect(
      (screen.getByTestId("map-finish-draw") as HTMLButtonElement).disabled,
    ).toBe(true);
    tapMap(-37.82, 144.97);
    expect(
      (screen.getByTestId("map-finish-draw") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("places a villa pin from a single tap and saves it as kind villa", async () => {
    const zones = zonesDouble();
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());

    fireEvent.click(screen.getByText("Place villa"));
    tapMap(-37.83, 144.98);
    fireEvent.click(screen.getByTestId("map-finish-villa"));
    fireEvent.change(screen.getByTestId("map-name-input"), {
      target: { value: "Villa 12" },
    });
    fireEvent.click(screen.getByTestId("map-save-new"));

    await waitFor(() => expect(screen.getByTestId("map-confirmation")).toBeTruthy());
    expect(zones.created).toEqual([
      { kind: "villa", name: "Villa 12", points: [{ lat: -37.83, lon: 144.98 }] },
    ]);
  });

  it("edits a zone: move a vertex by arming it then tapping the map (AC 4)", async () => {
    const zones = zonesDouble([zoneFixture()]);
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-row-zone-0001")).toBeTruthy());

    fireEvent.click(screen.getByTestId("map-edit-zone-0001"));
    const save = screen.getByTestId("map-save-edit") as HTMLButtonElement;
    expect(save.disabled).toBe(true); // nothing changed yet

    fireEvent.click(screen.getByTestId("map-move-vertex-2"));
    expect(screen.getByTestId("map-instructions").textContent).toContain(
      "move vertex 2",
    );
    tapMap(-37.9, 144.99);
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(screen.getByTestId("map-confirmation")).toBeTruthy());
    expect(zones.updated).toEqual([
      {
        id: "zone-0001",
        update: {
          points: [
            { lat: -37.81, lon: 144.96 },
            { lat: -37.9, lon: 144.99 },
            { lat: -37.82, lon: 144.97 },
          ],
        },
      },
    ]);
  });

  it("renames a zone through the edit form (AC 4)", async () => {
    const zones = zonesDouble([zoneFixture()]);
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-row-zone-0001")).toBeTruthy());

    fireEvent.click(screen.getByTestId("map-edit-zone-0001"));
    fireEvent.change(screen.getByTestId("map-edit-name-input"), {
      target: { value: "Rose garden extended" },
    });
    fireEvent.click(screen.getByTestId("map-save-edit"));

    await waitFor(() => expect(zones.updated.length).toBe(1));
    expect(zones.updated[0]).toEqual({
      id: "zone-0001",
      update: { name: "Rose garden extended" },
    });
  });

  it("soft-retires a zone: seam call made and the row leaves the active list (AC 4)", async () => {
    const zones = zonesDouble([zoneFixture()]);
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-row-zone-0001")).toBeTruthy());

    fireEvent.click(screen.getByTestId("map-retire-zone-0001"));

    await waitFor(() => expect(screen.getByTestId("map-confirmation")).toBeTruthy());
    expect(zones.retired).toEqual(["zone-0001"]);
    await waitFor(() =>
      expect(screen.queryByTestId("zone-row-zone-0001")).toBeNull(),
    );
    expect(screen.getByTestId("zone-list-empty")).toBeTruthy();
  });

  it("shows the tile-failure fallback on tileerror and drawing still works (AC 5)", async () => {
    const zones = zonesDouble();
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());

    const tileLayer = leafletState.tileLayers.at(-1) as FakeLayer | undefined;
    if (tileLayer === undefined) throw new Error("no tile layer created");
    act(() => {
      tileLayer.emit("tileerror", { error: new Error("aborted") });
    });
    expect(screen.getByTestId("map-tile-fallback").textContent).toBe(
      TILE_FALLBACK_TEXT,
    );

    // Degradation contract: drawing completes on the un-tiled canvas.
    fireEvent.click(screen.getByText("Draw zone"));
    tapMap(-37.81, 144.96);
    tapMap(-37.82, 144.96);
    tapMap(-37.82, 144.97);
    fireEvent.click(screen.getByTestId("map-finish-draw"));
    fireEvent.change(screen.getByTestId("map-name-input"), {
      target: { value: "Hothouse beds" },
    });
    fireEvent.click(screen.getByTestId("map-save-new"));
    await waitFor(() => expect(zones.created.length).toBe(1));

    // A successful tile load clears the fallback state again.
    act(() => {
      tileLayer.emit("tileload", {});
    });
    await waitFor(() =>
      expect(screen.queryByTestId("map-tile-fallback")).toBeNull(),
    );
  });

  it("surfaces a seam refusal as an alert without losing the drawn points", async () => {
    const zones = zonesDouble();
    const failing: GroundworkZones = {
      ...zones,
      async createZone() {
        return {
          ok: false,
          reason: "unauthorized",
          message: "Only the property manager can manage zones",
        };
      },
    };
    render(<MapScreen session={pmSession()} zones={failing} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());

    fireEvent.click(screen.getByText("Draw zone"));
    tapMap(-37.81, 144.96);
    tapMap(-37.82, 144.96);
    tapMap(-37.82, 144.97);
    fireEvent.click(screen.getByTestId("map-finish-draw"));
    fireEvent.change(screen.getByTestId("map-name-input"), {
      target: { value: "Rose garden" },
    });
    fireEvent.click(screen.getByTestId("map-save-new"));

    const alert = await screen.findByTestId("map-action-error");
    expect(alert.textContent).toBe("Only the property manager can manage zones");
    // The naming state survived: the form is still on screen with the value.
    expect(screen.getByTestId("map-name-form")).toBeTruthy();
    expect((screen.getByTestId("map-name-input") as HTMLInputElement).value).toBe(
      "Rose garden",
    );
  });

  it("surfaces a list-load failure as an alert", async () => {
    const failing: GroundworkZones = {
      ...zonesDouble(),
      async listActiveZones() {
        return { ok: false, reason: "unavailable", message: "Zones are offline right now" };
      },
    };
    render(<MapScreen session={staffSession()} zones={failing} />);
    const alert = await screen.findByTestId("map-error");
    expect(alert.textContent).toBe("Zones are offline right now");
  });

  // --- gv-tester additions (F-046): boundaries, cancel paths, cleanup ----

  it("keeps Save zone disabled while the name is empty or whitespace-only (boundary)", async () => {
    const zones = zonesDouble();
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());

    fireEvent.click(screen.getByText("Draw zone"));
    tapMap(-37.81, 144.96);
    tapMap(-37.82, 144.96);
    tapMap(-37.82, 144.97);
    fireEvent.click(screen.getByTestId("map-finish-draw"));

    const save = screen.getByTestId("map-save-new") as HTMLButtonElement;
    expect(save.disabled).toBe(true); // empty name
    fireEvent.change(screen.getByTestId("map-name-input"), {
      target: { value: "   " },
    });
    expect(save.disabled).toBe(true); // whitespace-only name never reaches the seam
    expect(zones.created).toEqual([]);
  });

  it("keeps Finish pin disabled until a villa pin is placed (villa boundary)", async () => {
    render(<MapScreen session={pmSession()} zones={zonesDouble()} />);
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());

    fireEvent.click(screen.getByText("Place villa"));
    const finish = screen.getByTestId("map-finish-villa") as HTMLButtonElement;
    expect(finish.disabled).toBe(true);
    tapMap(-37.83, 144.98);
    expect(finish.disabled).toBe(false);
  });

  it("cancelling the edit form returns to view mode without writing the seam", async () => {
    const zones = zonesDouble([zoneFixture()]);
    render(<MapScreen session={pmSession()} zones={zones} />);
    await waitFor(() => expect(screen.getByTestId("zone-row-zone-0001")).toBeTruthy());

    fireEvent.click(screen.getByTestId("map-edit-zone-0001"));
    fireEvent.change(screen.getByTestId("map-edit-name-input"), {
      target: { value: "Discarded rename" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // Back to view mode: the edit form is gone, the row keeps the old name,
    // and the seam received no write (cancel must never persist).
    expect(screen.queryByTestId("map-edit-form")).toBeNull();
    expect(screen.getByTestId("zone-row-zone-0001").textContent).toContain("Rose garden");
    expect(zones.updated).toEqual([]);
    expect(zones.retired).toEqual([]);
  });

  it("removes the Leaflet map on unmount (no leaked map instance)", async () => {
    const { unmount } = render(
      <MapScreen session={pmSession()} zones={zonesDouble()} />,
    );
    await waitFor(() => expect(screen.getByTestId("zone-list-empty")).toBeTruthy());
    expect(latestMap().removed).toBe(false);
    unmount();
    expect(latestMap().removed).toBe(true);
  });
});

/** Deterministic overlay fixture (F-047, §7.6). */
function overlayFixture(
  overrides: Partial<GroundworkMapOverlay> = {},
): GroundworkMapOverlay {
  return {
    id: "overlay-0001",
    villageKey: "default",
    imageRef: "data:image/png;base64,AAA",
    mime: "image/png",
    filename: "village-map.png",
    bounds: { south: -37.82, west: 144.96, north: -37.81, east: 144.97 },
    opacity: 0.7,
    visible: true,
    uploadedBy: "pm@groundwork.test",
    uploadedAt: "2026-12-03T09:00:00Z",
    ...overrides,
  };
}

/** Overlays seam double: an in-memory single record with the seam contract
 * (the stub-overlays shape, F-047); records upload/update calls. */
function overlayDouble(
  initial: GroundworkMapOverlay | null = null,
): GroundworkOverlays & {
  uploaded: Array<{ filename: string; mime: string }>;
  updated: Array<{ id: string; update: unknown }>;
} {
  const overlay: { current: GroundworkMapOverlay | null } = { current: initial };
  const uploaded: Array<{ filename: string; mime: string }> = [];
  const updated: Array<{ id: string; update: unknown }> = [];
  return {
    uploaded,
    updated,
    async getOverlay() {
      return {
        ok: true as const,
        overlay:
          overlay.current === null
            ? null
            : { ...overlay.current, bounds: { ...overlay.current.bounds } },
      };
    },
    async uploadOverlay(input) {
      uploaded.push({ filename: input.filename, mime: input.mime });
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(input.mime)
      ) {
        return {
          ok: false as const,
          reason: "invalid-input" as const,
          message: OVERLAY_MIME_MESSAGE,
        };
      }
      overlay.current = {
        id: "overlay-0001",
        villageKey: "default",
        imageRef: "data:image/png;base64,AAA",
        mime: input.mime,
        filename: input.filename,
        bounds: input.bounds ?? { south: -37.82, west: 144.96, north: -37.81, east: 144.97 },
        opacity: input.opacity ?? 0.7,
        visible: true,
        uploadedBy: "pm@groundwork.test",
        uploadedAt: "2026-12-03T09:00:00Z",
      };
      return {
        ok: true as const,
        overlay: { ...overlay.current, bounds: { ...overlay.current.bounds } },
      };
    },
    async updateOverlay(id, update) {
      updated.push({ id, update });
      if (overlay.current === null) {
        return {
          ok: false as const,
          reason: "not-found" as const,
          message: "No overlay has been uploaded yet",
        };
      }
      if (update.opacity !== undefined) overlay.current.opacity = update.opacity;
      if (update.visible !== undefined) overlay.current.visible = update.visible;
      if (update.bounds !== undefined) {
        overlay.current.bounds = { ...update.bounds };
      }
      return {
        ok: true as const,
        overlay: { ...overlay.current, bounds: { ...overlay.current.bounds } },
      };
    },
  };
}

describe("MapScreen overlay tracing (F-047)", () => {
  it("renders the overlay image layer over the basemap and the info line (deliverable 1)", async () => {
    render(
      <MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlayDouble(overlayFixture())} />,
    );
    const info = await screen.findByTestId("overlay-info");
    expect(info.textContent).toContain("village-map.png");
    expect(info.textContent).toContain("70% opacity");
    expect(info.textContent).toContain("visible");
    // The image layer rendered with the record's persisted opacity.
    expect(leafletState.imageOverlays).toHaveLength(1);
    expect(leafletState.imageOverlays[0]?.options).toMatchObject({
      opacity: 0.7,
      interactive: false,
    });
  });

  it("a hidden overlay is not rendered on the map (visibility persists, deliverable 2)", async () => {
    render(
      <MapScreen
        session={staffSession()}
        zones={zonesDouble()}
        overlays={overlayDouble(overlayFixture({ visible: false }))}
      />,
    );
    const info = await screen.findByTestId("overlay-info");
    expect(info.textContent).toContain("hidden");
    expect(leafletState.imageOverlays).toHaveLength(0);
  });

  it("a non-PM sees the overlay but no upload/opacity-edit controls (AC 4)", async () => {
    render(
      <MapScreen
        session={staffSession()}
        zones={zonesDouble()}
        overlays={overlayDouble(overlayFixture())}
      />,
    );
    await screen.findByTestId("overlay-info");
    expect(screen.queryByTestId("overlay-controls")).toBeNull();
    expect(screen.queryByTestId("overlay-file-input")).toBeNull();
    expect(screen.queryByTestId("overlay-opacity-input")).toBeNull();
    expect(screen.queryByTestId("overlay-trace-toggle")).toBeNull();
    expect(screen.queryByTestId("overlay-center-view")).toBeNull();
  });

  it("the PM gets upload, opacity, visibility, trace and reposition controls (deliverables 1-4)", async () => {
    render(
      <MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlayDouble(overlayFixture())} />,
    );
    await screen.findByTestId("overlay-controls");
    const fileInput = screen.getByTestId("overlay-file-input");
    expect(fileInput.getAttribute("accept")).toBe(
      "image/png,image/jpeg,image/webp",
    );
    const slider = screen.getByTestId("overlay-opacity-input") as HTMLInputElement;
    expect(slider.value).toBe("70");
    expect(slider.getAttribute("aria-valuenow")).toBe("70");
    expect(screen.getByTestId("overlay-trace-toggle").getAttribute("aria-pressed")).toBe("false");
  });

  it("setting the opacity slider persists through the seam (AC 2)", async () => {
    const overlays = overlayDouble(overlayFixture());
    render(<MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlays} />);
    await screen.findByTestId("overlay-info");
    fireEvent.change(screen.getByTestId("overlay-opacity-input"), {
      target: { value: "40" },
    });
    await waitFor(() => expect(overlays.updated).toHaveLength(1));
    expect(overlays.updated[0]?.update).toEqual({ opacity: 0.4 });
    expect(screen.getByTestId("overlay-opacity-input").getAttribute("aria-valuenow")).toBe("40");
    expect(screen.getByTestId("overlay-opacity-value").textContent).toBe("40%");
  });

  it("the trace toggle is DOM-assertable and renders at tracing opacity (AC 3)", async () => {
    const overlays = overlayDouble(overlayFixture());
    render(<MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlays} />);
    await screen.findByTestId("overlay-info");
    fireEvent.click(screen.getByTestId("overlay-trace-toggle"));
    expect(screen.getByTestId("overlay-trace-toggle").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("overlay-info").textContent).toContain("tracing opacity");
    expect(screen.getByTestId("map-instructions").textContent).toContain("Trace mode is on");
    // The image re-renders at the fixed tracing opacity, not the slider's.
    await waitFor(() =>
      expect(leafletState.imageOverlays.at(-1)?.options).toMatchObject({ opacity: 0.85 }),
    );
  });

  it("drawing remains available during trace mode (AC 3)", async () => {
    render(
      <MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlayDouble(overlayFixture())} />,
    );
    await screen.findByTestId("overlay-info");
    fireEvent.click(screen.getByTestId("overlay-trace-toggle"));
    fireEvent.click(screen.getByText("Draw zone"));
    await waitFor(() => expect(screen.getByTestId("map-point-count").textContent).toBe("0"));
    tapMap(-37.812, 144.962);
    expect(screen.getByTestId("map-point-count").textContent).toBe("1");
  });

  it("a .pdf selection is refused with the image-only message (deliverable 6, AC 5)", async () => {
    const overlays = overlayDouble();
    render(<MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlays} />);
    await screen.findByTestId("overlay-controls");
    fireEvent.change(screen.getByTestId("overlay-file-input"), {
      target: {
        files: [
          new File([new Uint8Array([37, 80, 68, 70])], "village-map.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });
    const alert = await screen.findByTestId("map-action-error");
    expect(alert.textContent).toBe(OVERLAY_MIME_MESSAGE);
    expect(overlays.uploaded).toHaveLength(0);
  });

  it("an image selection uploads through the seam (deliverable 1)", async () => {
    const overlays = overlayDouble();
    render(<MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlays} />);
    await screen.findByTestId("overlay-controls");
    fireEvent.change(screen.getByTestId("overlay-file-input"), {
      target: {
        files: [
          new File([new Uint8Array([137, 80, 78, 71])], "village-map.png", {
            type: "image/png",
          }),
        ],
      },
    });
    await waitFor(() => expect(overlays.uploaded).toHaveLength(1));
    expect(overlays.uploaded[0]).toEqual({
      filename: "village-map.png",
      mime: "image/png",
    });
    const confirmation = await screen.findByTestId("map-confirmation");
    expect(confirmation.textContent).toBe("Map overlay uploaded");
    // The uploaded overlay renders immediately.
    await waitFor(() => expect(leafletState.imageOverlays).toHaveLength(1));
    expect(screen.getByTestId("overlay-info").textContent).toContain("village-map.png");
  });

  it("the reposition controls write scaled and view-centered bounds (deliverable 4)", async () => {
    const overlays = overlayDouble(overlayFixture());
    render(<MapScreen session={pmSession()} zones={zonesDouble()} overlays={overlays} />);
    await screen.findByTestId("overlay-info");
    fireEvent.click(screen.getByTestId("overlay-grow"));
    await waitFor(() => expect(overlays.updated).toHaveLength(1));
    const grown = overlays.updated[0]?.update as { bounds: { south: number; north: number } };
    expect(grown.bounds.south).toBeLessThan(-37.82);
    expect(grown.bounds.north).toBeGreaterThan(-37.81);

    fireEvent.click(screen.getByTestId("overlay-center-view"));
    await waitFor(() => expect(overlays.updated).toHaveLength(2));
    expect(overlays.updated[1]?.update).toEqual({
      bounds: { south: -1, west: -1, north: 1, east: 1 },
    });

    const before = (overlays.updated[1]?.update as { bounds: { south: number } }).bounds;
    fireEvent.click(screen.getByTestId("overlay-shrink"));
    await waitFor(() => expect(overlays.updated).toHaveLength(3));
    const shrunk = overlays.updated[2]?.update as { bounds: { south: number } };
    expect(shrunk.bounds.south).toBeGreaterThan(before.south);
  });
});
