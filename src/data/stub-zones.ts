import { normalizeIdentity } from "./task-validation";
import { validateNewZone, validateZoneUpdate } from "./zone-validation";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type {
  GroundworkCreateZoneResult,
  GroundworkGetZoneResult,
  GroundworkListZonesResult,
  GroundworkRetireZoneResult,
  GroundworkUpdateZoneResult,
  GroundworkUser,
  GroundworkZone,
  GroundworkZones,
} from "./types";

export interface StubZonesDeps {
  /** The signed-in caller, for attribution and PM gating (F-003). */
  currentUser(): GroundworkUser | null;
  /** The stub's injectable clock (same `now` the rest of the stub uses). */
  now(): string;
}

/**
 * §7.6 zones/villas on the stub provider (F-045): deterministic in-memory
 * state with the exact contract the Supabase adapter implements — PM-gated
 * create/edit/soft-retire, signed-in reads, village-scoped rows (§7.15),
 * soft-retire without deletion (§7.17). Zones stay online-managed (§7.9);
 * the stub has no network to be offline from, so no outbox is involved.
 */
export function createStubZones(deps: StubZonesDeps): GroundworkZones {
  const { currentUser, now } = deps;

  /** In-memory zone records (F-045), insertion-ordered; ids minted here. */
  const zones: GroundworkZone[] = [];
  let zoneSequence = 0;

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const notManager = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

  /** Fresh copies of zone records: callers never hold the shared state. */
  function copyZone(zone: GroundworkZone): GroundworkZone {
    return {
      ...zone,
      points: zone.points.map((point) => ({ ...point })),
    };
  }

  /** Village-scoped zone lookup by id (§7.15). */
  function findZone(id: string): GroundworkZone | undefined {
    const normalized = id.trim();
    return zones.find(
      (zone) =>
        zone.id === normalized && zone.villageKey === DEFAULT_VILLAGE_KEY,
    );
  }

  return {
    async listActiveZones(): Promise<GroundworkListZonesResult> {
      if (currentUser() === null) return signedOut("Sign in to see zones");
      const active = zones
        .filter(
          (zone) =>
            zone.villageKey === DEFAULT_VILLAGE_KEY && !zone.retired,
        )
        .sort((a, b) =>
          a.name === b.name
            ? a.id.localeCompare(b.id)
            : a.name.localeCompare(b.name),
        )
        .map(copyZone);
      return { ok: true, zones: active };
    },

    async getZone(id): Promise<GroundworkGetZoneResult> {
      if (currentUser() === null) return signedOut("Sign in to see zones");
      const zone = findZone(id);
      if (zone === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: "No zone found for this id",
        };
      }
      // Retired zones resolve here too (§7.17: history stays inspectable).
      return { ok: true, zone: copyZone(zone) };
    },

    async createZone(input): Promise<GroundworkCreateZoneResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to draw zones");
      if (user.role !== "property-manager") {
        return notManager("Only the property manager can manage zones");
      }
      const validated = validateNewZone(input);
      if (!validated.ok) return invalid(validated.message);
      zoneSequence += 1;
      const zone: GroundworkZone = {
        id: `zone-${String(zoneSequence).padStart(4, "0")}`,
        villageKey: DEFAULT_VILLAGE_KEY,
        kind: validated.value.kind,
        name: validated.value.name,
        points: validated.value.points,
        createdBy: normalizeIdentity(user.email),
        createdAt: now(),
        retired: false,
      };
      zones.push(zone);
      return { ok: true, zone: copyZone(zone) };
    },

    async updateZone(
      id,
      update,
    ): Promise<GroundworkUpdateZoneResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to edit zones");
      if (user.role !== "property-manager") {
        return notManager("Only the property manager can manage zones");
      }
      const zone = findZone(id);
      if (zone === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: "No zone found for this id",
        };
      }
      const validated = validateZoneUpdate(update, zone.kind);
      if (!validated.ok) return invalid(validated.message);
      // §7.17 correct-forward: the edit overwrites the current fields; the
      // audit fields keep who changed what visible.
      if (validated.value.name !== undefined) zone.name = validated.value.name;
      if (validated.value.points !== undefined) {
        zone.points = validated.value.points;
      }
      zone.editedBy = normalizeIdentity(user.email);
      zone.editedAt = now();
      return { ok: true, zone: copyZone(zone) };
    },

    async retireZone(id): Promise<GroundworkRetireZoneResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to manage zones");
      if (user.role !== "property-manager") {
        return notManager("Only the property manager can manage zones");
      }
      const zone = findZone(id);
      if (zone === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: "No zone found for this id",
        };
      }
      // §7.17 soft-retire: nothing is destroyed — the marker drops the zone
      // out of the active listings while it stays resolvable by id.
      zone.retired = true;
      zone.editedBy = normalizeIdentity(user.email);
      zone.editedAt = now();
      return { ok: true, zone: copyZone(zone) };
    },
  };
}
