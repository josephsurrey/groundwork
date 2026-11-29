// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import App from "./App";
import { STUB_FIXTURE_PASSWORD } from "./data/stub";

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
  window.location.hash = "";
});

/** Signs in through the real login screen against the stub data layer. */
async function signInAs(email: string) {
  render(<App />);
  fireEvent.change(screen.getByLabelText("Email", { exact: true }), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("Password", { exact: true }), {
    target: { value: STUB_FIXTURE_PASSWORD },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByTestId("identity-line");
}

function resetBetween() {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
  window.location.hash = "";
}

it("renders the Groundwork app shell", () => {
  const html = renderToString(<App />);
  expect(html).toContain('data-testid="app-shell"');
  expect(html).toContain("Groundwork");
});

it("shows the Accounts nav link only to the property manager (F-003)", async () => {
  await signInAs("gardener@groundwork.test");
  expect(screen.queryByTestId("nav-accounts")).toBeNull();

  resetBetween();
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("nav-accounts")).toBeDefined();
  expect(screen.getByRole("link", { name: "Accounts" })).toBeDefined();
});

it("routes #/accounts for the PM and blocks other roles (F-003)", async () => {
  await signInAs("pm@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-accounts"));
  await screen.findByRole("heading", { level: 1, name: "Accounts" });
  await screen.findByTestId("accounts-list");
  expect(await screen.findAllByTestId("account-row")).toHaveLength(3);

  resetBetween();
  await signInAs("gardener@groundwork.test");
  window.location.hash = "#/accounts";
  await screen.findByRole("heading", { level: 1, name: "Not authorized" });
  expect(screen.getByRole("alert").textContent).toContain("Not authorized");
  expect(screen.queryByTestId("accounts-list")).toBeNull();
});
