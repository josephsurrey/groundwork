// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import CaptureZoneMap from "./CaptureZoneMap";
import type { GroundworkZone } from "./data/types";

/**
 * F-060 (PROP-33): unit suite for the capture screen's zone map. Leaflet is
 * mocked wholesale (the MapScreen.test.tsx pattern): the suite asserts the
 * component's DOM, a11y attributes, and resolve behaviour — never Leaflet
 * internals or pixels. The fake records the maps, the shape layer, and the
 * drawn geometry so tests can emit map clicks and assert the tile-free
 * contract (no basemap traffic, capture works offline). Taps resolve through
 * the REAL pure resolver (zone-resolve.ts) — the same geometry the E2E map
 * scenarios pin (capture-zone-pick, capture-zone-retired-excluded), at unit
 * speed; the GPS-suggest and offline `unavailable` refusal messages live in
 * CaptureScreen (covered in CaptureScreen.test.tsx) — this component's
 * counterpart is the empty-list render path pinned below.
 *
 * vi.mock factories may only reference vi.hoisted values (hoisting order),
 * so the shared recorder state lives there and tests cast at the read site.
 */
const leafletState = vi.hoisted(() => ({
  maps: [] as unknown[],
  groups: [] as unknown[],
  polygons: [] as unknown[],
  pins: [] as unknown[],
  tileLayers: [] as unknown[],
}));

// Map taps emit Leaflet click events inside act() (the MapScreen pattern —
// onResolve may update a parent's state in real compositions).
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
  fitBounds: (bounds: unknown, options?: unknown) => void;
  fitted: Array<{ bounds: unknown; options: unknown }>;
}

interface FakeLayer extends FakeEvented {
  addTo: () => FakeLayer;
}

interface FakeGroup extends FakeEvented {
  addTo: () => FakeGroup;
  clearLayers: () => void;
  cleared: number;
  shapes: string[];
}

interface FakeShape {
  addTo: (target: FakeGroup) => FakeShape;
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
    const map: FakeMap = {
      on: fake.on.bind(fake),
      emit: fake.emit.bind(fake),
      removed: false,
      fitted: [],
      fitBounds: (bounds, options) => {
        map.fitted.push({ bounds, options });
      },
      remove: () => {
        map.removed = true;
      },
    };
    leafletState.maps.push(map);
    return map;
  };
  return {
    default: {
      map: makeMap,
      // CaptureZoneMap is tile-free by design; the recorder exists only so
      // tests can assert NO tile layer is ever created.
      tileLayer: (): FakeLayer => {
        const fake = makeFakeEvented();
        const layer: FakeLayer = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          addTo: () => layer,
        };
        leafletState.tileLayers.push(layer);
        return layer;
      },
      layerGroup: (): FakeGroup => {
        const fake = makeFakeEvented();
        const group: FakeGroup = {
          on: fake.on.bind(fake),
          emit: fake.emit.bind(fake),
          cleared: 0,
          shapes: [],
          addTo: () => group,
          clearLayers: () => {
            group.cleared += 1;
            group.shapes = [];
          },
        };
        leafletState.groups.push(group);
        return group;
      },
      polygon: (latlngs: unknown, options: unknown): FakeShape => {
        const shape: FakeShape = {
          addTo: (target) => {
            target.shapes.push("polygon");
            return shape;
          },
        };
        leafletState.polygons.push({ latlngs, options });
        return shape;
      },
      circleMarker: (latlng: unknown, options: unknown): FakeShape => {
        const shape: FakeShape = {
          addTo: (target) => {
            target.shapes.push("pin");
            return shape;
          },
        };
        leafletState.pins.push({ latlng, options });
        return shape;
      },
    },
  };
});

/** The latest fake map instance (the component initializes it on mount). */
function latestMap(): FakeMap {
  const map = leafletState.maps.at(-1);
  if (map === undefined) throw new Error("no map created");
  return map as FakeMap;
}

/** The latest fake layer group (created by the redraw effect). */
function latestGroup(): FakeGroup {
  const group = leafletState.groups.at(-1);
  if (group === undefined) throw new Error("no layer group created");
  return group as FakeGroup;
}

/** Simulates one map tap (Leaflet's event shape: latlng.lat / latlng.lng). */
function tapMap(lat: number, lon: number): void {
  act(() => {
    latestMap().emit("click", { latlng: { lat, lng: lon } });
  });
}

/** Deterministic zone fixture (village scale, the zone-resolve fixtures). */
function zoneFixture(overrides: Partial<GroundworkZone> = {}): GroundworkZone {
  return {
    id: "zone-park",
    villageKey: "default",
    kind: "zone",
    name: "Park",
    points: [
      { lat: 51.5, lon: -0.15 },
      { lat: 51.501, lon: -0.15 },
      { lat: 51.501, lon: -0.149 },
      { lat: 51.5, lon: -0.149 },
    ],
    createdBy: "pm@groundwork.test",
    createdAt: "2026-12-04T09:00:00.000Z",
    retired: false,
    ...overrides,
  };
}

/** A villa pin fixture south-east of the park (single point, kind villa). */
function villaFixture(): GroundworkZone {
  return zoneFixture({
    id: "zone-villa-12",
    kind: "villa",
    name: "Villa 12",
    points: [{ lat: 51.51, lon: -0.14 }],
  });
}

beforeEach(() => {
  leafletState.maps = [];
  leafletState.groups = [];
  leafletState.polygons = [];
  leafletState.pins = [];
  leafletState.tileLayers = [];
});

afterEach(() => {
  cleanup();
});

describe("CaptureZoneMap (F-060, PROP-33)", () => {
  it("renders the labelled map canvas and creates no tile layer (tile-free contract)", () => {
    render(<CaptureZoneMap zones={[zoneFixture()]} onResolve={vi.fn()} />);
    const canvas = screen.getByTestId("capture-zone-map");
    expect(canvas.getAttribute("aria-label")).toBe(
      "Zone map — tap to pick the zone",
    );
    expect(leafletState.maps).toHaveLength(1);
    expect(leafletState.tileLayers).toHaveLength(0);
  });

  it("draws zone outlines and villa pins, both non-interactive (taps reach the map)", () => {
    render(
      <CaptureZoneMap
        zones={[zoneFixture(), villaFixture()]}
        onResolve={vi.fn()}
      />,
    );
    expect(leafletState.polygons).toHaveLength(1);
    expect(leafletState.pins).toHaveLength(1);
    const polygon = leafletState.polygons[0] as { latlngs: unknown };
    expect(polygon.latlngs).toEqual(
      zoneFixture().points.map((point) => [point.lat, point.lon]),
    );
    const pin = leafletState.pins[0] as { latlng: unknown };
    expect(pin.latlng).toEqual([51.51, -0.14]);
    for (const record of [...leafletState.polygons, ...leafletState.pins]) {
      expect((record as { options: { interactive: boolean } }).options)
        .toMatchObject({ interactive: false });
    }
  });

  it("a tap inside a polygon resolves to that zone (zone-pick)", () => {
    const park = zoneFixture();
    const onResolve = vi.fn();
    render(<CaptureZoneMap zones={[park]} onResolve={onResolve} />);
    tapMap(51.5005, -0.1495); // inside the park rectangle
    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith(park);
  });

  it("a tap within the villa threshold selects the villa, a far tap resolves null", () => {
    const onResolve = vi.fn();
    render(
      <CaptureZoneMap
        zones={[zoneFixture(), villaFixture()]}
        onResolve={onResolve}
      />,
    );
    // 0.0001° of latitude ≈ 11 m — inside the 25 m villa-pin threshold.
    tapMap(51.5101, -0.14);
    expect(onResolve).toHaveBeenCalledWith(villaFixture());
    // Far from every polygon and pin: no match (the resolver's null contract).
    tapMap(60.0, 1.0);
    expect(onResolve).toHaveBeenLastCalledWith(null);
  });

  it("retired zones are never resolved — out of the active lists (§7.17)", () => {
    const wood = zoneFixture({
      id: "zone-wood",
      name: "Woodland walk",
      points: [
        { lat: 51.52, lon: -0.16 },
        { lat: 51.521, lon: -0.16 },
        { lat: 51.521, lon: -0.159 },
        { lat: 51.52, lon: -0.159 },
      ],
    });
    const retiredPark = { ...zoneFixture(), retired: true };
    const onResolve = vi.fn();
    render(
      <CaptureZoneMap zones={[retiredPark, wood]} onResolve={onResolve} />,
    );
    tapMap(51.5005, -0.1495); // inside the retired park's geometry
    expect(onResolve).toHaveBeenLastCalledWith(null);
    tapMap(51.5205, -0.1595); // inside the active wood
    expect(onResolve).toHaveBeenLastCalledWith(wood);
  });

  it("the view fits the zone bounds when the list arrives (padding 20,20)", () => {
    render(
      <CaptureZoneMap
        zones={[zoneFixture(), villaFixture()]}
        onResolve={vi.fn()}
      />,
    );
    const fitted = latestMap().fitted;
    expect(fitted).toHaveLength(1);
    expect(fitted[0]?.bounds).toEqual([
      [51.5, -0.15],
      [51.51, -0.14],
    ]);
    expect(fitted[0]?.options).toEqual({ padding: [20, 20] });
  });

  it("an empty list stays tap-anywhere — no fit, no shapes, taps resolve null", () => {
    // The offline `unavailable` refusal (F-045) leaves the parent's list
    // empty: the map must still render and never fit or draw.
    const onResolve = vi.fn();
    render(<CaptureZoneMap zones={[]} onResolve={onResolve} />);
    expect(latestMap().fitted).toHaveLength(0);
    expect(leafletState.polygons).toHaveLength(0);
    expect(leafletState.pins).toHaveLength(0);
    tapMap(51.5, -0.15);
    expect(onResolve).toHaveBeenLastCalledWith(null);
  });

  it("a changed list re-fits the view (gv-tester, F-060)", () => {
    // The fit effect tracks [zones]: when the list arrives from the seam or
    // the cache after mount, the view re-fits to the new bounds.
    const { rerender } = render(
      <CaptureZoneMap zones={[zoneFixture()]} onResolve={vi.fn()} />,
    );
    expect(latestMap().fitted).toHaveLength(1);
    rerender(
      <CaptureZoneMap zones={[villaFixture()]} onResolve={vi.fn()} />,
    );
    const fitted = latestMap().fitted;
    expect(fitted).toHaveLength(2);
    expect(fitted[1]?.bounds).toEqual([
      [51.51, -0.14],
      [51.51, -0.14],
    ]);
  });

  it("a villa with no points draws no pin and never crashes (gv-tester, F-060)", () => {
    // The empty-points guard sits before the kind branch, so the villa path
    // (circleMarker) must be skipped the same way the polygon path is.
    render(
      <CaptureZoneMap
        zones={[
          zoneFixture(),
          zoneFixture({
            id: "zone-villa-12",
            kind: "villa",
            name: "Villa 12",
            points: [],
          }),
        ]}
        onResolve={vi.fn()}
      />,
    );
    expect(leafletState.pins).toHaveLength(0);
    expect(leafletState.polygons).toHaveLength(1);
  });

  it("a zone with no points is skipped when drawing, never crashes", () => {
    render(
      <CaptureZoneMap
        zones={[zoneFixture(), zoneFixture({ id: "zone-empty", name: "Untraced bed", points: [] })]}
        onResolve={vi.fn()}
      />,
    );
    expect(leafletState.polygons).toHaveLength(1);
    expect(leafletState.pins).toHaveLength(0);
  });

  it("re-rendering with a new list clears and redraws the shared layer", () => {
    const { rerender } = render(
      <CaptureZoneMap zones={[zoneFixture()]} onResolve={vi.fn()} />,
    );
    expect(latestGroup().shapes).toEqual(["polygon"]);
    rerender(
      <CaptureZoneMap
        zones={[zoneFixture(), villaFixture()]}
        onResolve={vi.fn()}
      />,
    );
    const group = latestGroup();
    // One clear per draw run: the initial draw plus the redraw.
    expect(group.cleared).toBe(2);
    expect(group.shapes).toEqual(["polygon", "pin"]);
    expect(leafletState.polygons).toHaveLength(2); // first draw + redraw
    expect(leafletState.pins).toHaveLength(1);
  });

  it("the resolver re-arms every render: a tap after a list change resolves the new list", () => {
    const onResolve = vi.fn();
    const { rerender } = render(
      <CaptureZoneMap zones={[zoneFixture()]} onResolve={onResolve} />,
    );
    tapMap(51.5005, -0.1495);
    expect(onResolve).toHaveBeenLastCalledWith(zoneFixture());
    const extended = zoneFixture({ name: "Park extension" });
    rerender(<CaptureZoneMap zones={[extended]} onResolve={onResolve} />);
    tapMap(51.5005, -0.1495);
    expect(onResolve).toHaveBeenLastCalledWith(extended);
    expect(
      (onResolve.mock.calls.at(-1)?.[0] as GroundworkZone | null)?.name,
    ).toBe("Park extension");
  });

  it("unmount removes the Leaflet map (no leaked instance)", () => {
    const { unmount } = render(
      <CaptureZoneMap zones={[zoneFixture()]} onResolve={vi.fn()} />,
    );
    expect(latestMap().removed).toBe(false);
    unmount();
    expect(latestMap().removed).toBe(true);
  });
});
