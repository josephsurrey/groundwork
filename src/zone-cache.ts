/**
 * The capture screen's last-known active-zones cache (F-048, §7.6/§7.9):
 * zones are online-managed (F-045 — the adapters refuse zone reads/writes
 * offline with `unavailable` up front), but capture works offline since M4,
 * so the app keeps the last successful `listActiveZones` read in local
 * storage and serves it when the seam refuses. No stale marker is required
 * for M5 (spec deliverable 5). localStorage-persisted with an injectable
 * Storage so unit tests never touch the browser global; every read returns
 * fresh copies.
 */

import type { GroundworkZone } from "./data/types";

/** Namespaced storage key (the stub session's naming precedent). */
export const ZONE_CACHE_KEY = "groundwork.zones.active-cache";

export interface ZoneCache {
  /** The cached active zones, or null when nothing usable is cached. */
  read(): GroundworkZone[] | null;
  /** Replaces the cache with a fresh online read (best-effort). */
  write(zones: GroundworkZone[]): void;
}

function parseCache(raw: string): GroundworkZone[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const zones: GroundworkZone[] = [];
    for (const entry of parsed) {
      const candidate = (entry ?? {}) as Partial<GroundworkZone>;
      if (
        typeof candidate.id !== "string" ||
        typeof candidate.name !== "string" ||
        !Array.isArray(candidate.points) ||
        typeof candidate.retired !== "boolean"
      ) {
        // A parseable-but-field-missing record is treated as no cache (the
        // F-047 corrupted-storage fallback pattern) — never a crash.
        return null;
      }
      zones.push(entry as GroundworkZone);
    }
    return zones;
  } catch {
    return null;
  }
}

export function createZoneCache(storage?: Storage): ZoneCache {
  // Node/jsdom-less environments expose no localStorage; the cache then
  // degrades to no-cache (capture still works, zones list unavailable).
  const backing: Storage | undefined =
    storage ?? (typeof window === "undefined" ? undefined : window.localStorage);

  function read(): GroundworkZone[] | null {
    if (backing === undefined) return null;
    try {
      const raw = backing.getItem(ZONE_CACHE_KEY);
      if (raw === null) return null;
      const zones = parseCache(raw);
      if (zones === null) {
        // Corrupted cache: drop it so the next online read rebuilds clean.
        backing.removeItem(ZONE_CACHE_KEY);
        return null;
      }
      // Fresh copies: callers never hold the cached array.
      return zones.map((zone) => ({
        ...zone,
        points: zone.points.map((point) => ({ ...point })),
      }));
    } catch {
      return null;
    }
  }

  function write(zones: GroundworkZone[]): void {
    if (backing === undefined) return;
    try {
      backing.setItem(ZONE_CACHE_KEY, JSON.stringify(zones));
    } catch {
      // A full/unavailable store must never break the capture flow (the
      // F-047 quota-refusal pattern): the cache is best-effort.
    }
  }

  return { read, write };
}
