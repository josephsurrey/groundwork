// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import LoginScreen from "./LoginScreen";
import type { GroundworkAuth, GroundworkSignInResult } from "./data/types";

/** jsdom here may not expose localStorage; persistence tests adapt. */
const HAS_LOCAL_STORAGE = typeof localStorage !== "undefined";

afterEach(() => {
  cleanup();
  if (HAS_LOCAL_STORAGE) localStorage.clear();
});

/** Auth double that never resolves on its own — lets a test observe the
 * submitting state before completing the sign-in. */
function pendingAuth(result: GroundworkSignInResult): {
  auth: GroundworkAuth;
  calls: Array<[string, string]>;
  release: () => void;
} {
  const calls: Array<[string, string]> = [];
  let resolvers: Array<(value: GroundworkSignInResult) => void> = [];
  const auth: GroundworkAuth = {
    signIn: (email, password) => {
      calls.push([email, password]);
      return new Promise((resolve) => resolvers.push(resolve));
    },
    signOut: () => Promise.resolve(),
    getSession: () => Promise.resolve(null),
    onAuthChange: () => () => {},
  };
  return {
    auth,
    calls,
    release: () => {
      const all = resolvers;
      resolvers = [];
      for (const resolve of all) resolve(result);
    },
  };
}

describe("LoginScreen", () => {
  it("renders labeled email and password inputs and a named submit button", () => {
    render(<LoginScreen />);
    expect(screen.getByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("renders the login screen region with the Groundwork heading", () => {
    render(<LoginScreen />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Groundwork");
  });

  it("shows the invalid-credentials message for a wrong password", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "pm@groundwork.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "not-the-fixture-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Invalid email or password");
  });

  it("signs in with valid fixture credentials and shows the identity line", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "gardener@groundwork.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "groundwork-dev" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const identity = await screen.findByTestId("identity-line");
    expect(identity.textContent).toContain("Gina Gardener");
    expect(identity.textContent).toContain("Gardening team");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("signs out from the signed-in home and returns to the login screen", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "lawn@groundwork.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "groundwork-dev" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByTestId("signed-in-home");

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    const signIn = await screen.findByRole("button", { name: "Sign in" });
    expect(signIn).toBeTruthy();
    expect(screen.queryByTestId("signed-in-home")).toBeNull();
  });

  // Skipped when jsdom does not expose localStorage (HAS_LOCAL_STORAGE is
  // false): the test asserts real-storage session persistence, which cannot
  // run without it. Gate: runs only when localStorage exists.
  it.skipIf(!HAS_LOCAL_STORAGE)(
    "restores the session from localStorage on reload (signed-in home renders)",
    async () => {
    // First mount: sign in with fixture credentials (persists via the stub).
    const first = render(<App />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "pm@groundwork.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "groundwork-dev" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByTestId("signed-in-home");
    first.unmount();

    // Second mount: simulated reload — the stub restores the session from
    // its namespaced localStorage key.
    render(<App />);
    const identity = await screen.findByTestId("identity-line");
    expect(identity.textContent).toContain("Pat Manager");
    expect(identity.textContent).toContain("Property manager");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    },
  );

  it("keeps the app-shell testid present with Groundwork text", () => {
    const { container } = render(<App />);
    expect(container.querySelector('[data-testid="app-shell"]')).toBeTruthy();
    expect(container.textContent).toContain("Groundwork");
  });

  it("shows a generic error when signIn rejects (failure path)", async () => {
    const rejectingAuth: GroundworkAuth = {
      signIn: () => Promise.reject(new Error("network down")),
      signOut: () => Promise.resolve(),
      getSession: () => Promise.resolve(null),
      onAuthChange: () => () => {},
    };
    render(<LoginScreen auth={rejectingAuth} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Sign-in failed. Please try again.");
  });

  it("ignores a second submit while one is pending (double-click guard)", async () => {
    const deferred = pendingAuth({
      ok: false,
      reason: "unavailable",
      message: "Sign-in is not available yet",
    });
    render(<LoginScreen auth={deferred.auth} />);
    const button = screen.getByRole("button", { name: "Sign in" });
    fireEvent.click(button);
    fireEvent.click(button);
    deferred.release();
    await screen.findByRole("alert");
    expect(deferred.calls).toEqual([["", ""]]);
    expect(button.textContent).toBe("Sign in");
  });

  it("disables the submit button and clears a stale error while submitting", async () => {
    const deferred = pendingAuth({
      ok: false,
      reason: "unavailable",
      message: "Sign-in is not available yet",
    });
    render(<LoginScreen auth={deferred.auth} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    deferred.release();
    await screen.findByRole("alert");

    // Second attempt: the old error must disappear while the request is
    // pending, and the button must be disabled.
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    deferred.release();
    await screen.findByRole("alert");
  });

  it("renders the empty state before any submit (no alert element)", () => {
    render(<LoginScreen />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the provider's disabled-account message", async () => {
    render(
      <LoginScreen
        auth={staticAuth({
          ok: false,
          reason: "disabled",
          message: "This account has been disabled",
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This account has been disabled");
  });

  it("shows the provider's unavailable message", async () => {
    render(
      <LoginScreen
        auth={staticAuth({
          ok: false,
          reason: "unavailable",
          message: "Sign-in is not available yet",
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Sign-in is not available yet");
  });

  it("shows the invalid-credentials message for an empty submit", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Invalid email or password");
    expect(screen.queryByTestId("signed-in-home")).toBeNull();
  });

  it("signed-in home keeps the shell contract and shows the PM role label", async () => {
    const { container } = render(<App />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "pm@groundwork.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "groundwork-dev" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const identity = await screen.findByTestId("identity-line");
    expect(identity.textContent).toContain("Pat Manager");
    expect(identity.textContent).toContain("Property manager");
    // Contract regression: app-shell + visible "Groundwork" survive sign-in.
    expect(
      container.querySelector('[data-testid="app-shell"]'),
    ).toBeTruthy();
    expect(container.textContent).toContain("Groundwork");
    expect(screen.queryByTestId("login-screen")).toBeNull();
  });
});

/** Auth double that always resolves with the given result (no delay). */
function staticAuth(result: GroundworkSignInResult): GroundworkAuth {
  return {
    signIn: () => Promise.resolve(result),
    signOut: () => Promise.resolve(),
    getSession: () => Promise.resolve(null),
    onAuthChange: () => () => {},
  };
}
