import { describe, expect, it, vi } from "vitest";
import type {
  CreateStaffAdminClient,
  CreateStaffDeps,
  CreateStaffUser,
} from "./handler";
import { handleCreateStaffRequest } from "./handler";

/** Deterministic mocked admin client (no network, no Deno). */
function makeDeps(
  options: {
    caller?: CreateStaffUser | null;
    listUsers?: CreateStaffUser[];
    createdUser?: CreateStaffUser | null;
    createUserError?: { message: string; status?: number } | null;
  } = {},
) {
  const createUser = vi.fn((_init: {
    email: string;
    password: string;
    email_confirm?: boolean;
    user_metadata?: Record<string, unknown>;
    app_metadata?: Record<string, unknown>;
  }) =>
    Promise.resolve({
      data: { user: options.createdUser ?? null },
      error: options.createUserError ?? null,
    }),
  );
  const admin: CreateStaffAdminClient = {
    auth: {
      getUser: vi.fn(() =>
        Promise.resolve({
          data: { user: options.caller ?? null },
          error: null,
        }),
      ),
      admin: {
        listUsers: vi.fn(() =>
          Promise.resolve({
            data: {
              users: options.listUsers ?? (options.caller ? [options.caller] : []),
            },
            error: null,
          }),
        ),
        createUser,
        updateUserById: vi.fn(() =>
          Promise.resolve({ data: { user: null }, error: null }),
        ),
      },
    },
  };
  const deps: CreateStaffDeps = {
    env: {
      get: (name) => (name === "STAFF_ADMIN_KEY" ? "test-admin-key" : undefined),
    },
    createAdminClient: vi.fn(() => admin),
  };
  return { deps, createUser };
}

function post(body: unknown, token = "caller-jwt"): Request {
  return new Request("https://example.supabase.co/functions/v1/create-staff", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("create-staff authorization (F-003 rework, mocked admin client)", () => {
  const callerUser = (
    appMetadata: Record<string, unknown> | null,
    userMetadata: Record<string, unknown> = {},
  ): CreateStaffUser => ({
    id: "caller-1",
    email: "caller@groundwork.test",
    app_metadata: appMetadata,
    user_metadata: userMetadata,
  });

  it("denies 403 when user_metadata claims property-manager but app_metadata.role is missing", async () => {
    // user_metadata is self-editable by the signed-in user (Supabase
    // self-service profile update) — it can never authorize this function.
    const { deps, createUser } = makeDeps({
      caller: callerUser(null, { role: "property-manager" }),
    });
    const response = await handleCreateStaffRequest(
      post({
        action: "create",
        email: "nora@groundwork.test",
        password: "harvest-2026",
        displayName: "Nora Newgardener",
        role: "gardening-team",
      }),
      deps,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it("denies 403 when app_metadata.role is another role even though user_metadata claims property-manager", async () => {
    const { deps, createUser } = makeDeps({
      caller: callerUser({ role: "gardening-team" }, { role: "property-manager" }),
    });
    const response = await handleCreateStaffRequest(
      post({ action: "list" }),
      deps,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it("authorizes on app_metadata.role alone and writes the new role to app_metadata (display name to user_metadata)", async () => {
    const { deps, createUser } = makeDeps({
      caller: callerUser(
        { role: "property-manager" },
        { display_name: "Pat Manager" },
      ),
      createdUser: callerUser(
        { role: "lawn-team" },
        { display_name: "Nora Newgardener" },
      ),
    });
    const response = await handleCreateStaffRequest(
      post({
        action: "create",
        email: "nora@groundwork.test",
        password: "harvest-2026",
        displayName: "Nora Newgardener",
        role: "lawn-team",
      }),
      deps,
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      ok?: unknown;
      account?: { role?: string };
    };
    expect(body.ok).toBe(true);
    expect(body.account?.role).toBe("lawn-team");
    expect(createUser).toHaveBeenCalledTimes(1);
    const init = createUser.mock.calls[0]?.[0];
    expect(init?.app_metadata).toEqual({ role: "lawn-team" });
    expect(init?.user_metadata).toEqual({ display_name: "Nora Newgardener" });
  });

  it("lists roles from app_metadata first; a self-granted user_metadata.role is display-only", async () => {
    const { deps } = makeDeps({
      caller: callerUser({ role: "property-manager" }, {}),
      listUsers: [
        callerUser(
          { role: "gardening-team" },
          { role: "property-manager" },
        ),
      ],
    });
    const response = await handleCreateStaffRequest(
      post({ action: "list" }),
      deps,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok?: unknown;
      accounts?: Array<{ role?: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.accounts?.[0]?.role).toBe("gardening-team");
  });
});
