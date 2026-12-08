import { useEffect, useState } from "react";
import { data } from "./data";
import LoginScreen from "./LoginScreen";
import AccountsScreen from "./AccountsScreen";
import CaptureScreen from "./CaptureScreen";
import BoardScreen from "./BoardScreen";
import { LazyChunk } from "./lazy-chunk";
import SchedulesScreen from "./SchedulesScreen";
import SettingsScreen from "./SettingsScreen";
import TaskDetailScreen from "./TaskDetailScreen";
import RecentTasks from "./RecentTasks";
import SyncStatus from "./SyncStatus";
import { ROLE_LABELS } from "./roles";
import {
  isUnknownHash,
  resolveRoute,
  resolveTaskId,
  ROUTE_HASHES,
} from "./routes";
import type { GroundworkSession } from "./data/types";

// F-072 (PROP-46): the map seam (Leaflet + the map-only modules) loads via
// dynamic import — off the critical path for every non-map screen. The
// module-level loader keeps a stable identity so LazyChunk's effect only
// re-runs it on an explicit retry.
const loadMapScreen = (): Promise<typeof import("./MapScreen")> =>
  import("./MapScreen");

/**
 * Signed-in home (F-002): identity line with the current user's display name
 * and role, plus a sign-out control. The shell testid and the visible
 * "Groundwork" text are contractual (smoke gate + E2E first-launch) and stay
 * present in both signed-out and signed-in states. The rest of the signed-in
 * home is minimal: identity line, the recent-captures list (F-011), sign-out.
 */
function SignedInHome({ session }: { session: GroundworkSession }) {
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await data.auth.signOut();
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <section data-testid="signed-in-home" aria-labelledby="home-heading">
      <h1 id="home-heading">Groundwork</h1>
      <p data-testid="identity-line">
        Signed in as {session.user.displayName} (
        {ROLE_LABELS[session.user.role]})
      </p>
      {/* Pending-sync surface (F-036): online/offline, the queued count,
          failed records, and the manual retry — the §7.9 field-worker read
          of what is waiting to sync, above the recent list. */}
      <SyncStatus />
      {/* Recent captures (F-011): the last 10 tasks from the seam, newest
          first, with an honest empty state while there are none. */}
      <h2 data-testid="recent-captures-heading">Recent captures</h2>
      <RecentTasks />
      <button type="button" onClick={handleSignOut} disabled={signingOut}>
        Sign out
      </button>
    </section>
  );
}

/**
 * Raw location-hash listener (F-008): resolution happens in the route table
 * (src/routes.ts, the single source of route truth); this hook only tracks
 * the hash so re-renders follow hashchange events.
 */
function useHashRoute(): string {
  const [hash, setHash] = useState(() =>
    typeof window === "undefined" ? "" : window.location.hash,
  );
  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  return hash;
}

export default function App() {
  const [session, setSession] = useState<GroundworkSession | null>(null);
  const hash = useHashRoute();

  useEffect(() => {
    let active = true;
    void data.auth.getSession().then((restored) => {
      if (active) setSession(restored);
    });
    const unsubscribe = data.auth.onAuthChange((changed) => {
      if (active) setSession(changed);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Unknown hashes (F-008): normalize the address bar to #/ so an unknown
  // deep link lands — and stays — on the home view. Known routes (including
  // #/) keep their hash; the signed-out gate below is untouched.
  useEffect(() => {
    if (isUnknownHash(hash) && typeof window !== "undefined") {
      window.location.hash = ROUTE_HASHES.home;
    }
  }, [hash]);

  const route = resolveRoute(hash);

  return (
    <main data-testid="app-shell">
      {session === null ? (
        <LoginScreen onSignedIn={setSession} />
      ) : (
        <>
          <nav aria-label="Primary">
            <a href={ROUTE_HASHES.home}>Home</a>
            {/* F-022: the board is the §7.10(a) check-in surface — my tasks
                plus team queues — so every signed-in role gets the link,
                staff-wide like capture. */}
            <a href={ROUTE_HASHES.board} data-testid="nav-board">
              Board
            </a>
            {/* F-008: capture is staff-wide (§7.5) — every signed-in role
                gets the link; only the route gate below is role-aware. */}
            <a href={ROUTE_HASHES.capture} data-testid="nav-capture">
              Capture
            </a>
            {/* F-046: the map is a staff-wide view surface (§7.6); zones
                view-only for non-PM — the screen itself gates the draw/edit
                controls, so every signed-in role gets the link. */}
            <a href={ROUTE_HASHES.map} data-testid="nav-map">
              Map
            </a>
            {/* F-063: schedules are a staff-wide view surface (§8/M6) — the
                generated-tasks-ahead view reads to every signed-in role;
                the screen itself gates the PM's manage controls. */}
            <a href={ROUTE_HASHES.schedules} data-testid="nav-schedules">
              Schedules
            </a>
            {/* F-075: per-user notification settings are staff-wide (§7.10
                tunes per-user) — every signed-in role gets the link; the
                digest toggle is gated inside the screen. */}
            <a href={ROUTE_HASHES.settings} data-testid="nav-settings">
              Settings
            </a>
            {/* §7.12: account management is property-manager only, so the
                link is visible to nobody else. */}
            {session.user.role === "property-manager" ? (
              <a href={ROUTE_HASHES.accounts} data-testid="nav-accounts">
                Accounts
              </a>
            ) : null}
          </nav>
          {route === "capture" ? (
            <CaptureScreen />
          ) : route === "board" ? (
            <BoardScreen session={session} />
          ) : route === "map" ? (
            // F-072: the map screen rides an async chunk; the plain loading
            // state shows while it fetches, the role="alert" affordance on
            // chunk-load failure (the SW precache serves both offline, §7.9).
            <LazyChunk
              load={loadMapScreen}
              render={(MapScreen) => <MapScreen session={session} />}
              loading={<p data-testid="map-loading">Loading map…</p>}
              errorTestid="map-load-error"
              errorText="The map could not be loaded."
            />
          ) : route === "schedules" ? (
            <SchedulesScreen session={session} />
          ) : route === "settings" ? (
            <SettingsScreen session={session} />
          ) : route === "task" ? (
            // F-023: the id comes from the hash; resolveRoute only returned
            // "task" when a well-formed id was present.
            <TaskDetailScreen
              session={session}
              taskId={resolveTaskId(hash) ?? ""}
            />
          ) : route === "accounts" ? (
            <AccountsScreen session={session} />
          ) : (
            <SignedInHome session={session} />
          )}
        </>
      )}
    </main>
  );
}
