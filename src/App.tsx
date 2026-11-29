import { useEffect, useState } from "react";
import { data } from "./data";
import LoginScreen from "./LoginScreen";
import AccountsScreen from "./AccountsScreen";
import CaptureScreen from "./CaptureScreen";
import { ROLE_LABELS } from "./roles";
import { isUnknownHash, resolveRoute, ROUTE_HASHES } from "./routes";
import type { GroundworkSession } from "./data/types";

/**
 * Signed-in home (F-002): identity line with the current user's display name
 * and role, plus a sign-out control. The shell testid and the visible
 * "Groundwork" text are contractual (smoke gate + E2E first-launch) and stay
 * present in both signed-out and signed-in states. The rest of the signed-in
 * home is minimal: identity line, M2 empty state, sign-out (F-002/F-004).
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
      {/* Honest empty state (F-004): nothing fake is shown. Task capture is
          live as of F-008 (M2); the recent list is still to come (F-011). */}
      <p data-testid="home-empty-state">
        No tasks to show yet. Task capture is on the Capture tab (M2); the
        recent list arrives later.
      </p>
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
            {/* F-008: capture is staff-wide (§7.5) — every signed-in role
                gets the link; only the route gate below is role-aware. */}
            <a href={ROUTE_HASHES.capture} data-testid="nav-capture">
              Capture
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
