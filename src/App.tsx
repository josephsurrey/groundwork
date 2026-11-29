import { useEffect, useState } from "react";
import { data } from "./data";
import LoginScreen from "./LoginScreen";
import type { GroundworkRole, GroundworkSession } from "./data/types";

/** Role display text per design doc §7.2. */
const ROLE_LABELS: Record<GroundworkRole, string> = {
  "property-manager": "Property manager",
  "gardening-team": "Gardening team",
  "lawn-team": "Lawn team",
};

/**
 * Signed-in home (F-002): identity line with the current user's display name
 * and role, plus a sign-out control. The shell testid and the visible
 * "Groundwork" text are contractual (smoke gate + E2E first-launch) and stay
 * present in both signed-out and signed-in states. The rest of the signed-in
 * home is minimal and lands fully in F-004.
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
      <button type="button" onClick={handleSignOut} disabled={signingOut}>
        Sign out
      </button>
    </section>
  );
}

export default function App() {
  const [session, setSession] = useState<GroundworkSession | null>(null);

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

  return (
    <main data-testid="app-shell">
      {session === null ? (
        <LoginScreen onSignedIn={setSession} />
      ) : (
        <SignedInHome session={session} />
      )}
    </main>
  );
}
