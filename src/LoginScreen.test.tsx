// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import LoginScreen from "./LoginScreen";
import type { GroundworkAuth, GroundworkSignInResult } from "./data/types";

afterEach(cleanup);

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

  it("shows the not-available message in an alert region on submit", async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "pm@groundwork.test" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "groundwork-dev" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Sign-in is not available yet");
  });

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
});
