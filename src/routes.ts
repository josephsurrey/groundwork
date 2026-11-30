/**
 * Route table (F-008): the single source of route truth. Hash routing stays
 * (deep links like #/accounts work under `vite preview` with no server
 * rewrites), but matching is EXACT — the F-003 startsWith prefix match is
 * superseded per the F-004 PM verdict (carried through the M1 stage review).
 * Unknown hashes resolve to home; App normalizes their address bar to #/ so
 * an unknown deep link lands — and stays — on the home view.
 */

/** The app's routes (M2: home, capture, accounts; M3 adds the board). */
export type GroundworkRoute = "home" | "capture" | "accounts" | "board";

/** The canonical hash for each route. Matching is against these exact strings. */
export const ROUTE_HASHES: Readonly<Record<GroundworkRoute, string>> = {
  home: "#/",
  capture: "#/capture",
  accounts: "#/accounts",
  board: "#/board",
};

const KNOWN_HASHES: ReadonlySet<string> = new Set(
  Object.values(ROUTE_HASHES),
);

/**
 * Resolves a raw location hash to a route by exact match. The empty hash
 * (first load, no fragment) and #/ are home; anything unknown is also home —
 * the view is deterministic either way (the redirect only cleans the address).
 */
export function resolveRoute(hash: string): GroundworkRoute {
  if (hash === ROUTE_HASHES.capture) return "capture";
  if (hash === ROUTE_HASHES.accounts) return "accounts";
  if (hash === ROUTE_HASHES.board) return "board";
  return "home";
}

/**
 * True when a non-empty hash matches no known route. App uses this to
 * redirect the address bar to #/; known routes (including #/) keep their hash.
 */
export function isUnknownHash(hash: string): boolean {
  return hash !== "" && !KNOWN_HASHES.has(hash);
}
