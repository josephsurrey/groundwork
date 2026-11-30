// F-014 AC2: direct unit test for the pure role-label map. roles.ts is the
// display-text map shared by the signed-in identity line and the accounts
// screen (design doc §7.2); these checks keep it total over the GroundworkRole
// union with a non-empty label per role instead of eroding silently.
import { describe, expect, it } from "vitest";
import { GROUNDWORK_ROLES } from "./data/types";
import { ROLE_LABELS } from "./roles";

describe("ROLE_LABELS (F-014)", () => {
  it("is total over the role union: no missing or extra keys", () => {
    expect([...Object.keys(ROLE_LABELS)].sort()).toEqual(
      [...GROUNDWORK_ROLES].sort(),
    );
  });

  it("gives every role a non-empty, untrimmed-safe display label", () => {
    for (const role of GROUNDWORK_ROLES) {
      const label = ROLE_LABELS[role];
      expect(typeof label).toBe("string");
      expect(label.trim().length).toBeGreaterThan(0);
      expect(label).toBe(label.trim());
    }
  });

  // F-014 tester follow-up: the totality check above would still pass if two
  // labels were swapped, so pin the exact display strings (design doc §2 role
  // names, title-cased) — a swap would silently misrender both consumers.
  it("pins the exact display label per role (swap guard)", () => {
    expect(ROLE_LABELS).toEqual({
      "property-manager": "Property manager",
      "gardening-team": "Gardening team",
      "lawn-team": "Lawn team",
    });
  });
});
