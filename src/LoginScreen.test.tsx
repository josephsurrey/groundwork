// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import LoginScreen from "./LoginScreen";

afterEach(cleanup);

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
});
