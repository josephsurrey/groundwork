import type { GroundworkRole } from "./data/types";

/**
 * Role display text per design doc §7.2 — shared by the signed-in identity
 * line and the accounts screen so both render roles identically.
 */
export const ROLE_LABELS: Record<GroundworkRole, string> = {
  "property-manager": "Property manager",
  "gardening-team": "Gardening team",
  "lawn-team": "Lawn team",
};
