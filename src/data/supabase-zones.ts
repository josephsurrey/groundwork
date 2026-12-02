import { normalizeIdentity } from "./task-validation";
import { validateNewZone, validateZoneUpdate } from "./zone-validation";
import { signedOut } from "./supabase-client";
import type {
  SupabaseDataClient,
  SupabaseZoneInsert,
  SupabaseZoneRow,
  SupabaseZoneUpdate,
} from "./supabase-client";
import { newZoneId } from "./supabase-rows";
import type {
  GroundworkConnectivity,
  GroundworkCreateZoneResult,
  GroundworkGetZoneResult,
  GroundworkListZonesResult,
  GroundworkRetireZoneResult,
  GroundworkUpdateZoneResult,
  GroundworkUser,
  GroundworkZone,
  GroundworkZones,
} from "./types";
import { DEFAULT_VILLAGE_KEY, GROUNDWORK_ZONE_KINDS } from "./types";

export interface SupabaseZonesDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  currentUser(): Promise<GroundworkUser | null>;
}

const ZONE_MESSAGES = {
  offlineRead: "Zones are unavailable offline",
  offlineWrite: "Zones are managed online; reconnect to edit zones",
  notFound: "No zone found for this id",
  notManager: "Only the property manager can manage zones",
} as const;

/**
 * §7.6 zones/villas on the Supabase provider (F-045): PM-gated create/edit/
 * soft-retire, signed-in reads, one village-scoped table (§7.15, migration
 * 0004_zones.sql). Zones stay ONLINE-managed — §7.9 enumerates the offline
 * ops (task creation, photos, status changes) and zone CRUD is not one of
 * them, so nothing here touches the outbox: offline attempts are refused up
 * front with a clear message instead of queueing a doomed request.
 */
export function createSupabaseZones(deps: SupabaseZonesDeps): GroundworkZones {
  const { client, connectivity, currentUser } = deps;

  const notManager = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const offlineRefusal = (): {
    ok: false;
    reason: "unavailable";
    message: string;
  } => ({ ok: false, reason: "unavailable", message: ZONE_MESSAGES.offlineWrite });

  /** Defensive kind read; the 0004 check constraint makes the fallback
   * unreachable (same pattern as rowStatus). */
  function rowKind(row: SupabaseZoneRow): GroundworkZone["kind"] {
    return (
      GROUNDWORK_ZONE_KINDS.find((candidate) => candidate === row.kind) ??
      "zone"
    );
  }

  function rowToZone(row: SupabaseZoneRow): GroundworkZone {
    const zone: GroundworkZone = {
      id: row.id,
      villageKey: row.village_key,
      kind: rowKind(row),
      name: row.name ?? "",
      points: (row.points ?? []).map((point) => ({ ...point })),
      createdBy: row.created_by ?? "",
      createdAt: row.created_at ?? "",
      retired: row.retired ?? false,
    };
    if (row.edited_by !== null && row.edited_by !== undefined) {
      zone.editedBy = row.edited_by;
    }
    if (row.edited_at !== null && row.edited_at !== undefined) {
      zone.editedAt = row.edited_at;
    }
    return zone;
  }

  async function readZoneRow(id: string): Promise<SupabaseZoneRow | null> {
    const { data, error } = await client
      .from("zones")
      .select()
      .eq("id", id.trim())
      .eq("village_key", DEFAULT_VILLAGE_KEY);
    if (error !== null) {
      throw new Error(`Could not read the zone: ${error.message}`);
    }
    return (data ?? [])[0] ?? null;
  }

  return {
    /** Active (non-retired) zones, name-ordered — pickers/suggestions. */
    async listActiveZones(): Promise<GroundworkListZonesResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see zones");
      if (!connectivity.online) {
        return {
          ok: false,
          reason: "unavailable",
          message: ZONE_MESSAGES.offlineRead,
        };
      }
      const { data, error } = await client
        .from("zones")
        .select()
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .eq("retired", false)
        .order("name", { ascending: true });
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not load zones: ${error.message}`,
        };
      }
      return { ok: true, zones: (data ?? []).map(rowToZone) };
    },

    /** By-id lookup, INCLUDING retired zones (§7.17 history by id). */
    async getZone(id): Promise<GroundworkGetZoneResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see zones");
      if (!connectivity.online) {
        return {
          ok: false,
          reason: "unavailable",
          message: ZONE_MESSAGES.offlineRead,
        };
      }
      let row: SupabaseZoneRow | null;
      try {
        row = await readZoneRow(id);
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error ? error.message : "Could not load the zone",
        };
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: ZONE_MESSAGES.notFound,
        };
      }
      return { ok: true, zone: rowToZone(row) };
    },

    /** PM-only: draw a new zone (polygon) or villa (pin). */
    async createZone(input): Promise<GroundworkCreateZoneResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to draw zones");
      if (user.role !== "property-manager") {
        return notManager(ZONE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offlineRefusal();
      const validated = validateNewZone(input);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const row: SupabaseZoneInsert = {
        id: newZoneId(),
        village_key: DEFAULT_VILLAGE_KEY,
        kind: validated.value.kind,
        name: validated.value.name,
        points: validated.value.points,
        created_by: normalizeIdentity(user.email),
        created_at: new Date().toISOString(),
        edited_by: null,
        edited_at: null,
        retired: false,
      };
      const { error } = await client.from("zones").insert(row);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the zone: ${error.message}`,
        };
      }
      return { ok: true, zone: rowToZone(row) };
    },

    /** PM-only: correct a zone's name and/or geometry (§7.6, §7.17). */
    async updateZone(
      id,
      update,
    ): Promise<GroundworkUpdateZoneResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to edit zones");
      if (user.role !== "property-manager") {
        return notManager(ZONE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offlineRefusal();
      let row: SupabaseZoneRow | null;
      try {
        row = await readZoneRow(id);
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error ? error.message : "Could not load the zone",
        };
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: ZONE_MESSAGES.notFound,
        };
      }
      const validated = validateZoneUpdate(update, rowKind(row));
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const changes: SupabaseZoneUpdate = {
        ...validated.value,
        edited_by: normalizeIdentity(user.email),
        edited_at: new Date().toISOString(),
      };
      const { error } = await client
        .from("zones")
        .update(changes)
        .eq("id", row.id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the zone: ${error.message}`,
        };
      }
      return { ok: true, zone: rowToZone({ ...row, ...changes } as SupabaseZoneRow) };
    },

    /** PM-only: soft-retire — out of active lists, resolvable by id (§7.17). */
    async retireZone(id): Promise<GroundworkRetireZoneResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to manage zones");
      if (user.role !== "property-manager") {
        return notManager(ZONE_MESSAGES.notManager);
      }
      if (!connectivity.online) return offlineRefusal();
      let row: SupabaseZoneRow | null;
      try {
        row = await readZoneRow(id);
      } catch (error) {
        return {
          ok: false,
          reason: "unavailable",
          message:
            error instanceof Error ? error.message : "Could not load the zone",
        };
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: ZONE_MESSAGES.notFound,
        };
      }
      const changes: SupabaseZoneUpdate = {
        retired: true,
        edited_by: normalizeIdentity(user.email),
        edited_at: new Date().toISOString(),
      };
      const { error } = await client
        .from("zones")
        .update(changes)
        .eq("id", row.id)
        .eq("village_key", DEFAULT_VILLAGE_KEY);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the zone: ${error.message}`,
        };
      }
      return { ok: true, zone: rowToZone({ ...row, ...changes } as SupabaseZoneRow) };
    },
  };
}
