import { useState } from "react";
import type { FormEvent } from "react";
import { data } from "./data";
import type { GroundworkAuth, GroundworkSession } from "./data/types";

interface LoginScreenProps {
  /** Injectable for tests; defaults to the app's data layer. */
  auth?: GroundworkAuth;
  /** Called with the session after a successful sign-in (F-002). */
  onSignedIn?: (session: GroundworkSession) => void;
}

/**
 * Login screen (F-002): valid fixture credentials sign in; failures show an
 * inline error in an alert region. The shell testid and the visible
 * "Groundwork" text are contractual — the smoke gate and the E2E
 * first-launch scenario assert them.
 */
export default function LoginScreen({
  auth = data.auth,
  onSignedIn,
}: LoginScreenProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await auth.signIn(email, password);
      if (!result.ok) {
        setError(result.message);
      } else {
        onSignedIn?.(result.session);
      }
    } catch {
      setError("Sign-in failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section data-testid="login-screen" aria-labelledby="login-heading">
      <h1 id="login-heading">Groundwork</h1>
      <form onSubmit={handleSubmit}>
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <button type="submit" disabled={submitting}>
          Sign in
        </button>
      </form>
      {error === null ? null : (
        <p role="alert" data-testid="login-error">
          {error}
        </p>
      )}
    </section>
  );
}
