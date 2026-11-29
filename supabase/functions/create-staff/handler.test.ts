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
    getUserError?: { message: string } | null;
    adminKeyMissing?: boolean;
  } = {},
) {
  const createUser = vi.fn(
    (init: {
      email: string;
      password: string;
      email_confirm?: boolean;
      user_metadata?: Record<string, unknown>;
      app_metadata?: Record<string, unknown>;
    }) => {
      // Echo the request into the created user when the test supplies no
      // explicit fixture, mirroring what GoTrue stores.
      const user: CreateStaffUser = options.createdUser ?? {
        id: "created-1",
        email: init.email,
        app_metadata: init.app_metadata ?? null,
        user_metadata: init.user_metadata ?? null,
        banned_until: null,
      };
      return Promise.resolve({ data: { user }, error: options.createUserError ?? null });
    },
  );
  const updateUserById = vi.fn(
    (id: string, attributes: { ban_duration: string }) =>
      Promise.resolve({
        data: {
          user: {
            id,
            email: "gardener@groundwork.test",
            app_metadata: { role: "gardening-team" },
            // Simulate GoTrue: a ban duration is reflected as banned_until.
            banned_until:
              attributes.ban_duration === "none"
                ? null
                : "2099-01-01T00:00:00Z",
          } satisfies CreateStaffUser,
        },
        error: null,
      }),
  );
  const admin: CreateStaffAdminClient = {
    auth: {
      getUser: vi.fn(() =>
        Promise.resolve(
          options.getUserError
            ? { data: { user: null }, error: options.getUserError }
            : { data: { user: options.caller ?? null }, error: null },
        ),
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
        updateUserById,
      },
    },
  };
  const deps: CreateStaffDeps = {
    env: {
      get: (name) =>
        !options.adminKeyMissing && name === "STAFF_ADMIN_KEY"
          ? "test-admin-key"
          : undefined,
    },
    createAdminClient: vi.fn(() => admin),
  };
  return { deps, createUser, updateUserById, createAdminClient: deps.createAdminClient };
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

  it("denies 401 when the request carries no Authorization header and dispatches nothing (gv-tester)", async () => {
    const { deps, createUser } = makeDeps({
      caller: callerUser({ role: "property-manager" }),
    });
    const request = new Request(
      "https://example.supabase.co/functions/v1/create-staff",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "list" }),
      },
    );
    const response = await handleCreateStaffRequest(request, deps);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it("denies 401 when the JWT fails verification and dispatches nothing (gv-tester)", async () => {
    const { deps, createUser } = makeDeps({
      getUserError: { message: "invalid JWT" },
      caller: callerUser({ role: "property-manager" }),
    });
    const response = await handleCreateStaffRequest(
      post({ action: "list" }),
      deps,
    );
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it("refuses 500 not-configured when STAFF_ADMIN_KEY is absent, before any dispatch (gv-tester)", async () => {
    const { deps, createAdminClient, createUser } = makeDeps({
      adminKeyMissing: true,
      caller: callerUser({ role: "property-manager" }),
    });
    const response = await handleCreateStaffRequest(
      post({ action: "list" }),
      deps,
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(createUser).not.toHaveBeenCalled();
  });

  it("set-enabled maps enabled to ban_duration none and disable to the long ban, and reports not-found (gv-tester)", async () => {
    const target: CreateStaffUser = {
      id: "target-1",
      email: "gardener@groundwork.test",
      app_metadata: { role: "gardening-team" },
    };
    const { deps, updateUserById } = makeDeps({
      caller: callerUser({ role: "property-manager" }),
      listUsers: [target],
    });
    const disabled = await handleCreateStaffRequest(
      post({ action: "set-enabled", id: "gardener@groundwork.test", enabled: false }),
      deps,
    );
    expect(disabled.status).toBe(200);
    expect(updateUserById).toHaveBeenCalledWith("target-1", {
      ban_duration: "876000h",
    });
    await expect(disabled.json()).resolves.toMatchObject({
      ok: true,
      account: { enabled: false },
    });

    const enabled = await handleCreateStaffRequest(
      post({ action: "set-enabled", id: "gardener@groundwork.test", enabled: true }),
      deps,
    );
    expect(enabled.status).toBe(200);
    expect(updateUserById).toHaveBeenLastCalledWith("target-1", {
      ban_duration: "none",
    });
    await expect(enabled.json()).resolves.toMatchObject({
      ok: true,
      account: { enabled: true },
    });

    const ghost = await handleCreateStaffRequest(
      post({ action: "set-enabled", id: "ghost@groundwork.test", enabled: false }),
      deps,
    );
    expect(ghost.status).toBe(404);
    await expect(ghost.json()).resolves.toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });
});
