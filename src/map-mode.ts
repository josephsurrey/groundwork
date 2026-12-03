import type {
  GroundworkZonePoint,
} from "./data/types";

/**
 * The map screen's drawing/editing state machine (F-046/F-047), split out
 * of MapScreen.tsx (the 700-line module budget, F-041): the mode type, its
 * point helpers, and the instructions copy. Every state is DOM-assertable
 * (instructions text, point counts, button sets) and the map input is tap
 * coordinates (scripted input is allowed per the spec).
 */

export type MapMode =
  | { kind: "view" }
  | {
      kind: "draw-zone";
      points: GroundworkZonePoint[];
      naming: boolean;
      name: string;
    }
  | {
      kind: "place-villa";
      point: GroundworkZonePoint | null;
      naming: boolean;
      name: string;
    }
  | {
      kind: "edit-zone";
      id: string;
      name: string;
      initialName: string;
      points: GroundworkZonePoint[];
      initialPoints: GroundworkZonePoint[];
      /** Armed vertex for move-a-vertex editing; null until armed. */
      moveIndex: number | null;
    };

export const VIEW_MODE: MapMode = { kind: "view" };

/** Copy of a point list: mode state never aliases seam records. */
export function copyPoints(points: GroundworkZonePoint[]): GroundworkZonePoint[] {
  return points.map((point) => ({ ...point }));
}

export function pointsEqual(
  a: GroundworkZonePoint[],
  b: GroundworkZonePoint[],
): boolean {
  return (
    a.length === b.length &&
    a.every((point, index) => point.lat === b[index].lat && point.lon === b[index].lon)
  );
}

/** The map screen's instructions copy for the current mode (F-047 adds the
 * trace-mode line). Plain, glove-friendly field copy (design doc §11). */
export function buildInstructions(
  mode: MapMode,
  isPM: boolean,
  traceMode: boolean,
): string {
  if (mode.kind === "draw-zone") {
    if (mode.naming) return "Name the zone, then save it.";
    return `Tap the map to add polygon points. Points so far: ${mode.points.length}.`;
  }
  if (mode.kind === "place-villa") {
    if (mode.naming) return "Name the villa, then save it.";
    return mode.point === null
      ? "Tap the map to place the villa pin."
      : "Pin placed. Finish to name the villa.";
  }
  if (mode.kind === "edit-zone") {
    if (mode.moveIndex !== null) {
      return `Tap the map to move vertex ${mode.moveIndex + 1}.`;
    }
    return "Edit the name, move a vertex, or save your changes.";
  }
  if (traceMode) {
    return "Trace mode is on — the overlay shows at tracing opacity. Draw the zones over it.";
  }
  return isPM
    ? "Draw a zone, place a villa pin, or edit a zone from the list below."
    : "Zones and villas are view-only for your role.";
}
