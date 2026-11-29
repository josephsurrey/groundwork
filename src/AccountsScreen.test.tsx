// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import AccountsScreen from "./AccountsScreen";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import type {
  GroundworkAccounts,
  GroundworkListAccountsResult,
  GroundworkSession,
  GroundworkUser,
} from "./data/types";

const HAS_LOCAL_STORAGE = typeof localStorage !== "undefined";

afterEach(() => {
  cleanup();
  if (HAS_LOCAL_STORAGE) localStorage.clear();
});

function sessionFor(role: GroundworkSession["user"]["role"]): GroundworkSession {
  return {
    user: {
      email: role === "property-manager"
        ? "pm@groundwork.test"
        : "gardener@groundwork.test",
      displayName: role === "property-manager" ? "Pat Manager" : "Gina Gardener",
      role,
      enabled: true,
    },
  };
}

/** Accounts double with call recording; empty list by default. */
function mockAccounts(): GroundworkAccounts {
  return {
    listAccounts: vi.fn<() => Promise<GroundworkListAccountsResult>>(
      async () => ({ ok: true, accounts: [] }),
    ),
    createAccount: vi.fn(),
    setAccountEnabled: vi.fn(),
  };
}

function fillForm(overrides: {
  email?: string;
  displayName?: string;
  password?: string;
} = {}) {
  fireEvent.change(screen.getByLabelText("Email", { exact: true }), {
    target: { value: overrides.email ?? "nora@groundwork.test" },
  });
  fireEvent.change(screen.getByLabelText("Display name", { exact: true }), {
    target: { value: overrides.displayName ?? "Nora Newgardener" },
  });
  fireEvent.change(screen.getByLabelText("Password", { exact: true }), {
    target: { value: overrides.password ?? "harvest-2026" },
  });
}

describe("AccountsScreen (F-003)", () => {
  it("lists accounts for the property manager", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
    render(<AccountsScreen session={signedIn.session} accounts={layer.accounts} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Accounts" }),
    ).toBeDefined();
    await waitFor(() =>
      expect(screen.getAllByTestId("account-row")).toHaveLength(3),
    );
    expect(screen.getByText("pm@groundwork.test")).toBeDefined();
    expect(screen.getByText("Pat Manager")).toBeDefined();
    // The role label appears in the row cell AND the form's role options.
    expect(screen.getAllByText("Property manager").length).toBeGreaterThan(0);
  });

  it("creates an account from the form and shows it in the list", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
    render(<AccountsScreen session={signedIn.session} accounts={layer.accounts} />);

    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() =>
      expect(screen.getAllByTestId("account-row")).toHaveLength(4),
    );
    const row = screen
      .getAllByTestId("account-row")
      .find((candidate) =>
        candidate.textContent?.includes("nora@groundwork.test"),
      );
    expect(row?.textContent).toContain("Nora Newgardener");
    expect(row?.textContent).toContain("Gardening team");
    expect(row?.textContent).toContain("Enabled");
    // The form clears after success.
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("");
  });

  it("shows validation errors and never reaches the provider", async () => {
    const accounts = mockAccounts();
    render(<AccountsScreen session={sessionFor("property-manager")} accounts={accounts} />);

    fillForm({ email: "not-an-email" });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByTestId("accounts-form-error").textContent).toBe(
      "Enter a valid email address",
    );

    fillForm({ displayName: "   " });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByTestId("accounts-form-error").textContent).toBe(
      "Enter a display name",
    );

    fillForm({ password: "short" });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByTestId("accounts-form-error").textContent).toBe(
      "Password must be at least 8 characters",
    );

    expect(accounts.createAccount).not.toHaveBeenCalled();
  });

  it("surfaces the provider's duplicate-email error", async () => {
    const accounts = mockAccounts();
    accounts.createAccount = vi.fn(async () => ({
      ok: false as const,
      reason: "duplicate-email" as const,
      message: "An account with this email already exists",
    }));
    render(<AccountsScreen session={sessionFor("property-manager")} accounts={accounts} />);

    fillForm({ email: "pm@groundwork.test" });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() =>
      expect(
        screen.getByTestId("accounts-form-error").textContent,
      ).toBe("An account with this email already exists"),
    );
  });

  it("still shows the new row when the post-create refetch fails (gv-tester rework)", async () => {
    // Regression: create succeeds, the follow-up listAccounts() fails —
    // the row used to be silently missing until a reload.
    const accounts = mockAccounts();
    accounts.createAccount = vi.fn(async () => ({
      ok: true as const,
      account: {
        email: "nora@groundwork.test",
        displayName: "Nora Newgardener",
        role: "gardening-team" as const,
        enabled: true,
      },
    }));
    accounts.listAccounts = vi.fn(async () => ({
      ok: false as const,
      reason: "unavailable" as const,
      message: "The account service is unavailable",
    }));
    render(<AccountsScreen session={sessionFor("property-manager")} accounts={accounts} />);

    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      const row = screen
        .getAllByTestId("account-row")
        .find((candidate) =>
          candidate.textContent?.includes("nora@groundwork.test"),
        );
      expect(row).toBeDefined();
    });
  });

  it("tells other roles they are not authorized without touching the data layer", () => {
    const accounts = mockAccounts();
    render(<AccountsScreen session={sessionFor("gardening-team")} accounts={accounts} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Not authorized" }),
    ).toBeDefined();
    expect(screen.getByRole("alert").textContent).toContain("Not authorized");
    expect(screen.queryByTestId("accounts-list")).toBeNull();
    expect(accounts.listAccounts).not.toHaveBeenCalled();
    expect(accounts.createAccount).not.toHaveBeenCalled();
    expect(accounts.setAccountEnabled).not.toHaveBeenCalled();
  });

  it("disables and re-enables an account from its row", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
    render(<AccountsScreen session={signedIn.session} accounts={layer.accounts} />);

    await waitFor(() =>
      expect(screen.getAllByTestId("account-row")).toHaveLength(3),
    );
    const firstRow = screen.getAllByTestId("account-row")[0];
    fireEvent.click(within(firstRow).getByTestId("account-toggle"));
    await waitFor(() =>
      expect(
        within(firstRow).getByTestId("account-enabled").textContent,
      ).toBe("Disabled"),
    );
    fireEvent.click(within(firstRow).getByTestId("account-toggle"));
    await waitFor(() =>
      expect(
        within(firstRow).getByTestId("account-enabled").textContent,
      ).toBe("Enabled"),
    );
  });

  it("shows a list error when the provider fails", async () => {
    const accounts = mockAccounts();
    accounts.listAccounts = vi.fn(async () => ({
      ok: false as const,
      reason: "unavailable" as const,
      message: "The account service is unavailable",
    }));
    render(<AccountsScreen session={sessionFor("property-manager")} accounts={accounts} />);

    await waitFor(() =>
      expect(screen.getByTestId("accounts-list-error").textContent).toBe(
        "The account service is unavailable",
      ),
    );
  });

  it("renders an empty list for a provider with no accounts", async () => {
    const accounts = mockAccounts();
    const empty: GroundworkUser[] = [];
    accounts.listAccounts = vi.fn<() => Promise<GroundworkListAccountsResult>>(
      async () => ({ ok: true, accounts: empty }),
    );
    render(<AccountsScreen session={sessionFor("property-manager")} accounts={accounts} />);

    await waitFor(() =>
      expect(screen.queryByText("Loading…")).toBeNull(),
    );
    expect(screen.queryAllByTestId("account-row")).toHaveLength(0);
  });

  it("offers exactly the three §7.2 roles in the create form (gv-tester)", () => {
    const accounts = mockAccounts();
    render(<AccountsScreen session={sessionFor("property-manager")} accounts={accounts} />);
    const roleSelect = screen.getByLabelText("Role") as HTMLSelectElement;
    const options = Array.from(roleSelect.options).map((option) => option.textContent);
    expect(options).toEqual(["Property manager", "Gardening team", "Lawn team"]);
  });

  it("accepts a password of exactly 8 characters (boundary, gv-tester)", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "pm@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture PM sign-in failed");
    render(<AccountsScreen session={signedIn.session} accounts={layer.accounts} />);

    fillForm({ password: "12345678" });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    await waitFor(() =>
      expect(screen.getAllByTestId("account-row")).toHaveLength(4),
    );
  });
});
