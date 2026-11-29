import { useEffect, useState } from "react";
import { data } from "./data";
import LoginScreen from "./LoginScreen";
import AccountsScreen from "./AccountsScreen";
import { ROLE_LABELS } from "./roles";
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
      {/* Honest empty state (F-004): nothing fake is shown before M2 lands. */}
      <p data-testid="home-empty-state">
        No tasks to show yet. Task capture arrives in the next milestone (M2);
        sign-in and accounts are ready to use now.
      </p>
      <button type="button" onClick={handleSignOut} disabled={signingOut}>
        Sign out
      </button>
    </section>
  );
}

/**
 * Minimal hash routing (F-003): hash-based so deep links like #/accounts work
 * under `vite preview` with no server rewrites. Routes other than #/accounts
 * fall through to the signed-in home.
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

  const onAccountsRoute = hash.startsWith("#/accounts");

  return (
    <main data-testid="app-shell">
      {session === null ? (
        <LoginScreen onSignedIn={setSession} />
      ) : (
        <>
          <nav aria-label="Primary">
            <a href="#/">Home</a>
            {/* §7.12: account management is property-manager only, so the
                link is visible to nobody else. */}
            {session.user.role === "property-manager" ? (
              <a href="#/accounts" data-testid="nav-accounts">
                Accounts
              </a>
            ) : null}
          </nav>
          {onAccountsRoute ? (
            <AccountsScreen session={session} />
          ) : (
            <SignedInHome session={session} />
          )}
        </>
      )}
    </main>
  );
}
