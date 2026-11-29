// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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

it("shows the identity line with display name and role, plus the M2 empty state (F-004)", async () => {
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("identity-line").textContent).toBe(
    "Signed in as Pat Manager (Property manager)",
  );
  const empty = screen.getByTestId("home-empty-state");
  expect(empty.textContent).toContain("M2");
  expect(empty.textContent).toContain("Task capture");
});

it("sign-out returns to the login screen (F-004)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByTestId("login-screen");
  expect(screen.queryByTestId("signed-in-home")).toBeNull();
  expect(screen.queryByTestId("identity-line")).toBeNull();
});

it("shows the login screen for any route while signed out (F-004)", async () => {
  for (const route of ["#/accounts", "#/tasks", "#/unknown"]) {
    resetBetween();
    window.location.hash = route;
    render(<App />);
    await screen.findByTestId("login-screen");
    expect(screen.queryByTestId("signed-in-home")).toBeNull();
    expect(screen.queryByTestId("accounts-screen")).toBeNull();
  }
});

it("falls back to the signed-in home for unknown routes (F-004)", async () => {
  await signInAs("gardener@groundwork.test");
  window.location.hash = "#/nonsense";
  await screen.findByTestId("signed-in-home");
  expect(screen.getByTestId("identity-line").textContent).toBe(
    "Signed in as Gina Gardener (Gardening team)",
  );
  expect(screen.queryByTestId("accounts-screen")).toBeNull();
});

it("shows the signed-in home for the explicit #/ route (F-004)", async () => {
  await signInAs("pm@groundwork.test");
  window.location.hash = "#/";
  await screen.findByTestId("signed-in-home");
  expect(screen.getByTestId("identity-line").textContent).toContain(
    "Pat Manager",
  );
  expect(screen.queryByTestId("accounts-screen")).toBeNull();
});

it("falls back to the signed-in home for unknown routes as PM too (F-004)", async () => {
  await signInAs("pm@groundwork.test");
  window.location.hash = "#/nothing-here";
  await screen.findByTestId("signed-in-home");
  expect(screen.queryByTestId("accounts-screen")).toBeNull();
  expect(screen.getByTestId("nav-accounts")).toBeDefined();
});

it("shows an honest empty state with no fake task content (F-004)", async () => {
  await signInAs("pm@groundwork.test");
  const empty = screen.getByTestId("home-empty-state");
  expect(empty.textContent).toContain("No tasks to show yet");
  // The design doc forbids fake sample data before task capture exists (M2):
  // nothing on the signed-in home may wear a task-ish test id.
  expect(screen.queryByTestId((id) => /task/i.test(id))).toBeNull();
  expect(document.body.querySelector("table, ul, ol")).toBeNull();
});

it("shows the Capture nav link to every signed-in role (F-008)", async () => {
  await signInAs("gardener@groundwork.test");
  expect(screen.getByTestId("nav-capture")).toBeDefined();

  resetBetween();
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("nav-capture")).toBeDefined();
});

it("routes #/capture to the capture screen for any signed-in staff member (F-008)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-capture"));
  await screen.findByRole("heading", { level: 1, name: "Capture a task" });
  expect(screen.getByTestId("capture-screen")).toBeDefined();
  // Staff-wide: a direct deep link works the same as the nav link.
  resetBetween();
  await signInAs("lawn@groundwork.test");
  window.location.hash = "#/capture";
  await screen.findByRole("heading", { level: 1, name: "Capture a task" });
});

it("gates #/capture behind sign-in like every other route (F-008)", async () => {
  window.location.hash = "#/capture";
  render(<App />);
  await screen.findByTestId("login-screen");
  expect(screen.queryByTestId("capture-screen")).toBeNull();
  expect(screen.queryByTestId("signed-in-home")).toBeNull();
});

it("normalizes an unknown hash to #/ in the address bar (F-008 redirect)", async () => {
  await signInAs("gardener@groundwork.test");
  window.location.hash = "#/nope";
  await screen.findByTestId("signed-in-home");
  // Spec: "Unknown hashes behave deterministically (redirect to #/)" — the
  // view lands on home AND the address bar is cleaned up.
  await waitFor(() => expect(window.location.hash).toBe("#/"));
});
