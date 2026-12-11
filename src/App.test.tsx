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
import { data } from "./data";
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

it("shows the identity line with display name and role, plus the recent-captures empty state (F-011)", async () => {
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("identity-line").textContent).toBe(
    "Signed in as Pat Manager (Property manager)",
  );
  const empty = await screen.findByTestId("home-empty-state");
  expect(empty.textContent).toContain("No tasks captured yet");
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

it("shows an honest empty state with no fake task content (F-004/F-011)", async () => {
  await signInAs("pm@groundwork.test");
  const empty = await screen.findByTestId("home-empty-state");
  expect(empty.textContent).toContain("No tasks captured yet");
  // F-004 honesty, restated for F-011: with nothing captured the home
  // renders no list at all — rows exist only when the seam returned tasks.
  expect(
    screen.queryByTestId((id) => id.startsWith("recent-task")),
  ).toBeNull();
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

it("shows the Board nav link to every signed-in role (F-022)", async () => {
  await signInAs("gardener@groundwork.test");
  expect(screen.getByTestId("nav-board")).toBeDefined();

  resetBetween();
  await signInAs("lawn@groundwork.test");
  expect(screen.getByTestId("nav-board")).toBeDefined();

  resetBetween();
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("nav-board")).toBeDefined();
});

it("routes #/board to the board screen for any signed-in staff member (F-022)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-board"));
  await screen.findByRole("heading", { level: 1, name: "Task board" });
  expect(screen.getByTestId("board-screen")).toBeDefined();
  // Staff-wide: a direct deep link works the same as the nav link.
  resetBetween();
  await signInAs("lawn@groundwork.test");
  window.location.hash = "#/board";
  await screen.findByRole("heading", { level: 1, name: "Task board" });
});

it("shows the Map nav link to every signed-in role (F-046)", async () => {
  await signInAs("gardener@groundwork.test");
  expect(screen.getByTestId("nav-map")).toBeDefined();

  resetBetween();
  await signInAs("lawn@groundwork.test");
  expect(screen.getByTestId("nav-map")).toBeDefined();

  resetBetween();
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("nav-map")).toBeDefined();
});

it("routes #/map to the map screen for any signed-in staff member (F-046)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-map"));
  await screen.findByRole("heading", { level: 1, name: "Map" });
  expect(screen.getByTestId("map-screen")).toBeDefined();
  // Attribution text is in the DOM (license requirement, F-046 AC 1).
  expect(screen.getByTestId("map-attribution").textContent).toContain("Esri");
  // Staff-wide: a direct deep link works the same as the nav link.
  resetBetween();
  await signInAs("lawn@groundwork.test");
  window.location.hash = "#/map";
  await screen.findByRole("heading", { level: 1, name: "Map" });
  expect(screen.getByTestId("map-screen")).toBeDefined();
});

it("shows the Schedules nav link to every signed-in role (F-063)", async () => {
  await signInAs("gardener@groundwork.test");
  expect(screen.getByTestId("nav-schedules")).toBeDefined();

  resetBetween();
  await signInAs("lawn@groundwork.test");
  expect(screen.getByTestId("nav-schedules")).toBeDefined();

  resetBetween();
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("nav-schedules")).toBeDefined();
});

it("routes #/schedules to the schedules screen for any signed-in staff member (F-063)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-schedules"));
  await screen.findByRole("heading", { level: 1, name: "Schedules" });
  expect(screen.getByTestId("schedules-screen")).toBeDefined();
  // Staff-wide: a direct deep link works the same as the nav link.
  resetBetween();
  await signInAs("lawn@groundwork.test");
  window.location.hash = "#/schedules";
  await screen.findByRole("heading", { level: 1, name: "Schedules" });
  expect(screen.getByTestId("schedules-screen")).toBeDefined();
});

it("shows the Settings nav link to every signed-in role (F-075)", async () => {
  await signInAs("gardener@groundwork.test");
  expect(screen.getByTestId("nav-settings")).toBeDefined();

  resetBetween();
  await signInAs("lawn@groundwork.test");
  expect(screen.getByTestId("nav-settings")).toBeDefined();

  resetBetween();
  await signInAs("pm@groundwork.test");
  expect(screen.getByTestId("nav-settings")).toBeDefined();
});

it("routes #/settings to the settings screen for any signed-in staff member (F-075)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-settings"));
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  expect(screen.getByTestId("settings-screen")).toBeDefined();
  // Staff-wide: a direct deep link works the same as the nav link.
  resetBetween();
  await signInAs("lawn@groundwork.test");
  window.location.hash = "#/settings";
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  expect(screen.getByTestId("settings-screen")).toBeDefined();
});

it("gates #/settings behind sign-in like every other route (F-075)", async () => {
  window.location.hash = "#/settings";
  render(<App />);
  await screen.findByTestId("login-screen");
  expect(screen.queryByTestId("settings-screen")).toBeNull();
  expect(screen.queryByTestId("signed-in-home")).toBeNull();
});

it("gates #/schedules behind sign-in like every other route (F-063)", async () => {
  window.location.hash = "#/schedules";
  render(<App />);
  await screen.findByTestId("login-screen");
  expect(screen.queryByTestId("schedules-screen")).toBeNull();
  expect(screen.queryByTestId("signed-in-home")).toBeNull();
});

it("gates #/board behind sign-in like every other route (F-022)", async () => {
  window.location.hash = "#/board";
  render(<App />);
  await screen.findByTestId("login-screen");
  expect(screen.queryByTestId("board-screen")).toBeNull();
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

it("lists captured tasks on the home, newest first, with their fields (F-011)", async () => {
  // Unit-test jsdom has no localStorage: the stub's session reaches App via
  // onAuthChange, so sign in through the UI like the other tests do. The
  // seeded in-memory tasks cannot leak into earlier tests — this runs last.
  render(<App />);
  fireEvent.change(screen.getByLabelText("Email", { exact: true }), {
    target: { value: "gardener@groundwork.test" },
  });
  fireEvent.change(screen.getByLabelText("Password", { exact: true }), {
    target: { value: STUB_FIXTURE_PASSWORD },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByTestId("identity-line");
  // Honest empty state before anything is captured in this session.
  await screen.findByTestId("home-empty-state");

  // Seed two tasks through the real seam (the stub keeps tasks in memory).
  const first = await data.tasks.createTask({
    description: "First seeded capture",
    photos: [
      { bytes: new Uint8Array(8), filename: "a.jpg", mime: "image/jpeg" },
    ],
  });
  const second = await data.tasks.createTask({
    description: "Second seeded capture",
    location: { source: "manual", note: "Villa 3 shed" },
    photos: [
      { bytes: new Uint8Array(8), filename: "b.jpg", mime: "image/jpeg" },
    ],
  });
  if (!first.ok || !second.ok) throw new Error("stub task creation failed");

  // Leave home and return — the list refetches on remount, exactly as it
  // does after a real capture round-trip through #/capture.
  window.location.hash = "#/capture";
  await screen.findByTestId("capture-screen");
  window.location.hash = "#/";
  const rows = await screen.findAllByTestId("recent-task");
  expect(rows).toHaveLength(2);
  // Newest first: the second capture is the first row.
  expect(rows[0]?.textContent).toContain("Second seeded capture");
  expect(rows[1]?.textContent).toContain("First seeded capture");
  expect(rows[0]?.textContent).toContain("Villa 3 shed"); // note text
  expect(rows[0]?.textContent).toContain("1 photo");
  expect(rows[0]?.textContent).toContain("new"); // the only M2 status
  // Staff-wide: any signed-in member sees the list, still no Accounts link.
  expect(screen.queryByTestId("nav-accounts")).toBeNull();
});

it("route change mid-capture resets the unsent form (F-012 probe: recorded behavior)", async () => {
  await signInAs("gardener@groundwork.test");
  fireEvent.click(screen.getByTestId("nav-capture"));
  await screen.findByTestId("capture-screen");
  fireEvent.change(screen.getByLabelText("Description", { exact: true }), {
    target: { value: "Half-typed note before tapping Home" },
  });
  // Leave mid-form the way a field user would: tap Home, come back.
  fireEvent.click(screen.getByRole("link", { name: "Home" }));
  await screen.findByTestId("signed-in-home");
  fireEvent.click(screen.getByTestId("nav-capture"));
  await screen.findByTestId("capture-screen");
  // Recorded M2 behavior (F-012 probe): App conditionally renders
  // CaptureScreen per route, so it unmounts on route change and the unsent
  // description resets rather than being preserved. Pinned here so a future
  // draft-preservation decision (PM disposition) is a deliberate change.
  expect(
    (screen.getByLabelText("Description", { exact: true }) as HTMLInputElement)
      .value,
  ).toBe("");
});

it("routes #/task/:id to the task detail, from a board row and by deep link (F-023)", async () => {
  await signInAs("gardener@groundwork.test");
  const created = await data.tasks.createTask({
    description: "Detail deep-link target",
    photos: [
      { bytes: new Uint8Array(8), filename: "d.jpg", mime: "image/jpeg" },
    ],
  });
  if (!created.ok) throw new Error("stub task creation failed");

  // From the board: a row's link navigates to the detail view.
  fireEvent.click(screen.getByTestId("nav-board"));
  await screen.findByRole("heading", { level: 1, name: "Task board" });
  fireEvent.click(screen.getByText("Detail deep-link target"));
  await screen.findByRole("heading", { level: 1, name: "Task detail" });
  expect(screen.getByTestId("task-detail-description").textContent).toBe(
    "Detail deep-link target",
  );
  expect(window.location.hash).toBe(`#/task/${created.task.id}`);

  // Staff-wide: a direct deep link works the same as the row link.
  resetBetween();
  await signInAs("lawn@groundwork.test");
  window.location.hash = `#/task/${created.task.id}`;
  await screen.findByRole("heading", { level: 1, name: "Task detail" });
  expect(screen.getByTestId("task-detail-description").textContent).toBe(
    "Detail deep-link target",
  );
});

it("gates #/task/:id behind sign-in like every other route (F-023)", async () => {
  window.location.hash = "#/task/task-0001";
  render(<App />);
  await screen.findByTestId("login-screen");
  expect(screen.queryByTestId("task-detail-screen")).toBeNull();
  expect(screen.queryByTestId("signed-in-home")).toBeNull();
});

it("falls back to the signed-in home for a malformed task deep link (F-023)", async () => {
  await signInAs("gardener@groundwork.test");
  window.location.hash = "#/task/";
  await screen.findByTestId("signed-in-home");
  // Near-miss hashes stay unknown: the address bar is normalized to #/.
  await waitFor(() => expect(window.location.hash).toBe("#/"));
  expect(screen.queryByTestId("task-detail-screen")).toBeNull();
});
