/**
 * Route table (F-008): the single source of route truth. Hash routing stays
 * (deep links like #/accounts work under `vite preview` with no server
 * rewrites), but matching is EXACT — the F-003 startsWith prefix match is
 * superseded per the F-004 PM verdict (carried through the M1 stage review).
 * Unknown hashes resolve to home; App normalizes their address bar to #/ so
 * an unknown deep link lands — and stays — on the home view.
 */

/** The app's routes (M2: home, capture, accounts; M3 adds the board and the
 * task detail view; M5 adds the map; M6 adds schedules; M7 adds settings).
 * "task" is parameterized (see TASK_HASH_PREFIX below), so it has no entry
 * in ROUTE_HASHES. */
export type GroundworkRoute =
  | "home"
  | "capture"
  | "accounts"
  | "board"
  | "map"
  | "schedules"
  | "settings"
  | "task";

/** The canonical hash for each static route. Matching is against these exact
 * strings; the parameterized task route is matched by prefix instead. */
export const ROUTE_HASHES: Readonly<
  Record<Exclude<GroundworkRoute, "task">, string>
> = {
  home: "#/",
  capture: "#/capture",
  accounts: "#/accounts",
  board: "#/board",
  map: "#/map",
  schedules: "#/schedules",
  settings: "#/settings",
};

/**
 * Task detail (F-023): the one parameterized route, `#/task/<id>`. The id is
 * the seam's task id (e.g. `task-0001`); the board rows deep-link into it.
 */
export const TASK_HASH_PREFIX = "#/task/";

/** Builds the canonical detail hash for a task id (the single source of the
 * `#/task/:id` shape; routes.test.ts round-trips it). */
export function taskDetailHash(id: string): string {
  return `${TASK_HASH_PREFIX}${id}`;
}

/**
 * Extracts the task id from a detail hash, or null when the hash is not a
 * detail deep link. F-008's exact-match discipline carries over: an empty id,
 * a query suffix, or a further path segment is a near-miss — home, never a
 * partial match.
 */
export function resolveTaskId(hash: string): string | null {
  if (!hash.startsWith(TASK_HASH_PREFIX)) return null;
  const id = hash.slice(TASK_HASH_PREFIX.length);
  if (id.length === 0 || id.includes("/") || id.includes("?")) return null;
  return id;
}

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
  if (hash === ROUTE_HASHES.map) return "map";
  if (hash === ROUTE_HASHES.schedules) return "schedules";
  if (hash === ROUTE_HASHES.settings) return "settings";
  if (resolveTaskId(hash) !== null) return "task";
  return "home";
}

/**
 * True when a non-empty hash matches no known route. App uses this to
 * redirect the address bar to #/; known routes (including #/ and a
 * well-formed task deep link) keep their hash.
 */
export function isUnknownHash(hash: string): boolean {
  if (hash === "" || KNOWN_HASHES.has(hash)) return false;
  return resolveTaskId(hash) === null;
}
