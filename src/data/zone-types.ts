/**
 * §7.6 zones/villas types (F-045) — split out of types.ts (the 700-line
 * module budget, F-041) and re-exported through "./types" so every existing
 * import path keeps working.
 */

/**
 * §7.6 zone/villa kinds (F-045): a zone is an area drawn as a polygon, a
 * villa a point of interest marked with a single pin. One table/seam carries
 * both; the kind selects the geometry rules.
 */
export type GroundworkZoneKind = "zone" | "villa";

/** The two §7.6 kinds, canonical order. */
export const GROUNDWORK_ZONE_KINDS: readonly GroundworkZoneKind[] = [
  "zone",
  "villa",
];

/** One ordered point of a zone polygon or a villa pin (lat/lon degrees). */
export interface GroundworkZonePoint {
  lat: number;
  lon: number;
}

/**
 * A zone or villa record (F-045, §7.6): village-scoped (§7.15), with audit
 * fields and a §7.17 soft-retire marker — retired rows are never deleted,
 * they only drop out of the active listings.
 */
export interface GroundworkZone {
  id: string;
  villageKey: string;
  /** "zone" = polygon area (≥3 ordered points); "villa" = pin (one point). */
  kind: GroundworkZoneKind;
  name: string;
  /** Polygon: ordered point list (≥3); pin: exactly one point. */
  points: GroundworkZonePoint[];
  /** Email identity key of the PM who drew the zone (§7.6). */
  createdBy: string;
  /** ISO timestamp of creation. */
  createdAt: string;
  /** Last edit's actor/timestamp (§7.6 — zones are editable ongoing). */
  editedBy?: string;
  editedAt?: string;
  /** §7.17 soft-retire marker; never flipped back (correct-forward). */
  retired: boolean;
}

/** Input for createZone (F-045, §7.6): kind + name + geometry. */
export interface GroundworkNewZone {
  kind: GroundworkZoneKind;
  name: string;
  points: GroundworkZonePoint[];
}

/**
 * Input for updateZone (F-045, §7.6 — editable ongoing): name and/or
 * geometry. The kind is immutable — a villa does not become a zone;
 * corrections are made by retiring and redrawing (§7.17 correct-forward).
 */
export interface GroundworkZoneUpdate {
  name?: string;
  points?: GroundworkZonePoint[];
}

export type GroundworkCreateZoneResult =
  | { ok: true; zone: GroundworkZone }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "unavailable";
      message: string;
    };

export type GroundworkUpdateZoneResult =
  | { ok: true; zone: GroundworkZone }
  | {
      ok: false;
      reason: "unauthorized" | "invalid-input" | "not-found" | "unavailable";
      message: string;
    };

export type GroundworkRetireZoneResult =
  | { ok: true; zone: GroundworkZone }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/** Active (non-retired) zones of the session's village, name-ordered. */
export type GroundworkListZonesResult =
  | { ok: true; zones: GroundworkZone[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

/** One zone by id, INCLUDING retired rows (history stays inspectable). */
export type GroundworkGetZoneResult =
  | { ok: true; zone: GroundworkZone }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "unavailable";
      message: string;
    };

/**
 * §7.6 zones/villas on the data seam (F-045): PM-gated create/edit/
 * soft-retire; reads open to signed-in staff. Zones stay online-managed
 * (§7.9 enumerates the offline ops; zone CRUD is not one of them).
 * Moved here from types.ts (F-062 — the 700-line module budget, F-041);
 * still re-exported through "./types" so every import path keeps working.
 */
export interface GroundworkZones {
  /** Active (non-retired) zones — pickers, suggestions, the map overlay. */
  listActiveZones(): Promise<GroundworkListZonesResult>;
  /** By-id lookup, including retired zones (§7.17 history by id). */
  getZone(id: string): Promise<GroundworkGetZoneResult>;
  /** PM-only: draw a new zone (polygon) or villa (pin). */
  createZone(input: GroundworkNewZone): Promise<GroundworkCreateZoneResult>;
  /** PM-only: correct a zone's name and/or geometry (§7.6/§7.17). */
  updateZone(
    id: string,
    update: GroundworkZoneUpdate,
  ): Promise<GroundworkUpdateZoneResult>;
  /** PM-only: soft-retire — out of active lists, resolvable by id (§7.17). */
  retireZone(id: string): Promise<GroundworkRetireZoneResult>;
}
