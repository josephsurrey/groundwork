import { useState } from "react";
import type { FormEvent } from "react";
import { data } from "./data";
import type { GroundworkAuth } from "./data/types";

interface LoginScreenProps {
  /** Injectable for tests; defaults to the app's data layer (the stub until
   * F-002 wires real auth). */
  auth?: GroundworkAuth;
}

/**
 * Login screen skeleton (F-001). The shell testid and the visible
 * "Groundwork" text are contractual — the smoke gate and the E2E
 * first-launch scenario assert them. Submitting against the stub shows a
 * visible not-available message; real wiring lands in F-002 (which also
 * adds the signed-in shell state and keeps shell branding).
 */
export default function LoginScreen({ auth = data.auth }: LoginScreenProps) {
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
