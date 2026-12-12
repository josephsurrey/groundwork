import { describe, expect, it, vi } from "vitest";
import { handleDailyDigestRequest } from "./handler";
import type { DailyDigestAdminClient, DailyDigestFunctionDeps, DigestAuthUser } from "./handler";
import type { EmailSender, EmailMessage } from "../../../src/notify/email-sender";

// F-077 scheduled-function tests (AC 3): the daily-digest edge function's
// request contract, authorization, and wiring, exercised with injected
// doubles (the create-staff/notify-assignment precedent — the gates have no
// Deno runtime). The clock is MOCKED (deps.now), the sender is a capture
// double, and every notification failure is an HTTP-200 recorded outcome,
// never an error status (§3 line 82's best-effort invariant).

const TODAY = "2026-12-12";

function pmUser(overrides: Partial<DigestAuthUser> = {}): DigestAuthUser {
  return {
    id: "pm@groundwork.test",
    email: "pm@groundwork.test",
    app_metadata: { role: "property-manager" },
    ...overrides,
  };
}

function staffUser(overrides: Partial<DigestAuthUser> = {}): DigestAuthUser {
  return {
    id: "gardener@groundwork.test",
    email: "gardener@groundwork.test",
    app_metadata: { role: "gardening-team" },
    ...overrides,
  };
}

interface AdminFixtureOptions {
  users?: DigestAuthUser[];
  preferenceRows?: Array<{ user_id: string; digest_enabled: boolean }>;
  taskRows?: Array<Record<string, unknown>>;
  listUsersError?: { message: string } | null;
  getUserError?: { message: string } | null;
}

/** Scripted admin client serving the auth API and the two tables. */
function makeAdmin(options: AdminFixtureOptions = {}) {
  const queries: Array<{ table: string; column: string; value: string }> = [];
  const admin: DailyDigestAdminClient = {
    auth: {
      getUser: vi.fn(async () =>
        options.getUserError
          ? { data: { user: null }, error: options.getUserError }
          : { data: { user: null }, error: null },
      ),
      admin: {
        listUsers: vi.fn(async () =>
          options.listUsersError
            ? { data: { users: [] }, error: options.listUsersError }
            : { data: { users: options.users ?? [] }, error: null },
        ),
      },
    },
    from(table: string) {
      return {
        select() {
          return {
            eq: async (column: string, value: string) => {
              queries.push({ table, column, value });
              if (table === "notification_preferences") {
                return {
                  data: (options.preferenceRows ?? []).filter(
                    (row) => row.user_id === value,
                  ) as Array<Record<string, unknown>>,
                  error: null,
                };
              }
              return {
                data: (options.taskRows ?? []) as Array<Record<string, unknown>>,
                error: null,
              };
            },
          };
        },
      };
    },
  };
  return { admin, queries, getUser: admin.auth.getUser };
}

/** Capture sender: keeps every message handed to it. */
function captureSender(): EmailSender & { seen: EmailMessage[] } {
  const seen: EmailMessage[] = [];
  return {
    seen,
    async send(message) {
      seen.push({ ...message });
      return { ok: true };
    },
  };
}

function makeDeps(
  admin: DailyDigestAdminClient,
  options: {
    env?: Record<string, string>;
    sender?: EmailSender | null;
    now?: () => string;
    log?: (message: string) => void;
  } = {},
): DailyDigestFunctionDeps & {
  createdClients: Array<{ url: string; key: string }>;
  createdSenderConfigs: Array<{ apiKey: string; from: string }>;
} {
  const env = options.env ?? { SUPABASE_ADMIN_KEY: "test-only-service-role" };
  const createdClients: Array<{ url: string; key: string }> = [];
  const createdSenderConfigs: Array<{ apiKey: string; from: string }> = [];
  const sender = options.sender ?? null;
  return {
    createdClients,
    createdSenderConfigs,
    env: { get: (name) => env[name] },
    createAdminClient: (url, serviceRoleKey) => {
      createdClients.push({ url, key: serviceRoleKey });
      return admin;
    },
    createSender: (config) => {
      createdSenderConfigs.push(config);
      if (sender === null) {
        throw new Error("createSender must not be called without a key");
      }
      return sender;
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.log === undefined ? {} : { log: options.log }),
  };
}

function post(deps: { body?: unknown; auth?: string; method?: string } = {}): Request {
  const headers: Record<string, string> = {};
  if (deps.auth !== undefined) headers.Authorization = deps.auth;
  return new Request("https://fn.test/daily-digest", {
    method: deps.method ?? "POST",
    ...(deps.body === undefined ? {} : { body: JSON.stringify(deps.body) }),
    ...(deps.auth === undefined ? {} : { headers }),
  });
}

const BASE_TASK_ROWS = [
  {
    description: "Prune the roses",
    status: "new",
    scheduled_for: "2026-12-10",
    resident_requester_name: "Doris Higgins",
  },
  {
    description: "Sweep the paths",
    status: "done",
    scheduled_for: "2026-12-01",
  },
  {
    description: "Mulch Villa 3 border",
    status: "new",
  },
];

describe("daily-digest scheduled path (F-077 AC 3)", () => {
  it("enabled PMs are sent, staff and disabled PMs are skipped with reasons, banned users are not candidates — all under a mocked clock", async () => {
    const { admin } = makeAdmin({
      preferenceRows: [
        { user_id: "pm@groundwork.test", digest_enabled: true },
        { user_id: "gardener@groundwork.test", digest_enabled: true },
        { user_id: "off@groundwork.test", digest_enabled: false },
      ],
      taskRows: BASE_TASK_ROWS,
    });
    admin.auth.admin.listUsers = vi.fn(async () => ({
      data: {
        users: [
          pmUser(),
          staffUser(),
          pmUser({ id: "off@groundwork.test", email: "off@groundwork.test" }),
          pmUser({ id: "banned@groundwork.test", email: "banned@groundwork.test", banned_until: "2027-01-01T00:00:00.000Z" }),
        ],
      },
      error: null,
    }));
    const sender = captureSender();
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role", RESEND_API_KEY: "test-only-not-a-secret" },
      sender,
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { date: string; openCount: number; overdueCount: number; entries: Array<{ recipient: string; outcome: string; reason?: string }> } };
    expect(body.ok).toBe(true);
    expect(body.report.date).toBe(TODAY);
    // 3 task rows: done-but-overdue excluded, so open 2 / overdue 1.
    expect(body.report.openCount).toBe(2);
    expect(body.report.overdueCount).toBe(1);
    expect(body.report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "sent" },
      {
        recipient: "gardener@groundwork.test",
        outcome: "skipped",
        reason: "not-property-manager",
      },
      { recipient: "off@groundwork.test", outcome: "skipped", reason: "digest-off" },
    ]);
    // The banned account is not a candidate at all (no entry, no read).
    expect(body.report.entries.some((e) => e.recipient === "banned@groundwork.test")).toBe(false);
    // The sender was constructed ONLY with the env key + the verified from.
    expect(deps.createdSenderConfigs).toEqual([
      { apiKey: "test-only-not-a-secret", from: "Groundwork <grounds@groundwork.test>" },
    ]);
    // Exactly one real send: the enabled PM's digest.
    expect(sender.seen).toHaveLength(1);
    expect(sender.seen[0].to).toBe("pm@groundwork.test");
    expect(sender.seen[0].text).toContain("Open tasks: 2");
    expect(sender.seen[0].text).toContain("Overdue tasks: 1");
    // §7.7: the resident requester's name is NEVER in the email body.
    expect(sender.seen[0].text).not.toContain("Doris");
    expect(sender.seen[0].text).not.toContain("Higgins");
  });

  it("no RESEND_API_KEY: every candidate records skipped no-provider, the sender is never constructed, HTTP stays 200 (deliverable 4)", async () => {
    const { admin } = makeAdmin({
      users: [pmUser(), staffUser()],
      preferenceRows: [
        { user_id: "pm@groundwork.test", digest_enabled: true },
        { user_id: "gardener@groundwork.test", digest_enabled: true },
      ],
      taskRows: BASE_TASK_ROWS,
    });
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role" },
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { entries: Array<{ outcome: string; reason?: string }>; openCount: number } };
    expect(body.ok).toBe(true);
    expect(body.report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "skipped", reason: "no-provider" },
      { recipient: "gardener@groundwork.test", outcome: "skipped", reason: "no-provider" },
    ]);
    // The counts stay honest even when every send is skipped.
    expect(body.report.openCount).toBe(2);
    expect(deps.createdSenderConfigs).toEqual([]);
  });

  it("a failing tasks read is recorded in errors, never an HTTP error", async () => {
    const { admin } = makeAdmin({ users: [pmUser()] });
    admin.from = () => {
      throw new Error("tasks table unavailable");
    };
    const log = vi.fn();
    const deps = makeDeps(admin, { now: () => `${TODAY}T08:00:00.000Z`, log });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { errors: string[]; entries: unknown[] } };
    expect(body.ok).toBe(true);
    // The throw happens at the admin client's from() itself — the raw
    // message propagates to the core's never-throw boundary and lands in
    // the report's errors, verbatim.
    expect(body.report.errors).toEqual(["tasks table unavailable"]);
    expect(body.report.entries).toEqual([]);
  });

  it("DIGEST_WEBHOOK_SECRET set: a missing or wrong bearer is 401; the right bearer passes", async () => {
    const { admin } = makeAdmin({ users: [pmUser()] });
    const deps = makeDeps(admin, {
      env: {
        SUPABASE_ADMIN_KEY: "test-only-service-role",
        DIGEST_WEBHOOK_SECRET: "cron-secret",
      },
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const denied = await handleDailyDigestRequest(post(), deps);
    expect(denied.status).toBe(401);
    const wrong = await handleDailyDigestRequest(post({ auth: "Bearer wrong" }), deps);
    expect(wrong.status).toBe(401);
    const ok = await handleDailyDigestRequest(post({ auth: "Bearer cron-secret" }), deps);
    expect(ok.status).toBe(200);
  });

  it("DIGEST_WEBHOOK_SECRET unset: the local-dev affordance accepts the scheduled POST (the F-076 posture)", async () => {
    const { admin } = makeAdmin({ users: [pmUser()] });
    const deps = makeDeps(admin, { now: () => `${TODAY}T08:00:00.000Z` });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(200);
  });

  it("a failing accounts listing is a 500 unavailable (the run cannot even enumerate candidates)", async () => {
    const { admin } = makeAdmin({ listUsersError: { message: "auth down" } });
    const deps = makeDeps(admin, { now: () => `${TODAY}T08:00:00.000Z` });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(500);
    const body = (await response.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("unavailable");
  });

  it("missing SUPABASE_ADMIN_KEY env: 503-shaped 500 unavailable before any auth work", async () => {
    const { admin } = makeAdmin({ users: [pmUser()] });
    const deps = makeDeps(admin, { env: {}, now: () => `${TODAY}T08:00:00.000Z` });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(500);
    const body = (await response.json()) as { ok: boolean; reason: string };
    expect(body.reason).toBe("unavailable");
    expect(deps.createdClients).toEqual([]);
  });

  it("method routing: OPTIONS answers the CORS preflight; GET is 405", async () => {
    const { admin } = makeAdmin({ users: [] });
    const deps = makeDeps(admin, { now: () => `${TODAY}T08:00:00.000Z` });
    const preflight = await handleDailyDigestRequest(
      new Request("https://fn.test/daily-digest", { method: "OPTIONS" }),
      deps,
    );
    expect(preflight.status).toBe(200);
    const get = await handleDailyDigestRequest(post({ method: "GET" }), deps);
    expect(get.status).toBe(405);
  });
});

describe("daily-digest test path (mode: test — the settings screen's PM action)", () => {
  function testPost(auth: string): Request {
    return new Request("https://fn.test/daily-digest", {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "test" }),
    });
  }

  it("a PM JWT runs the digest for the caller only and re-verifies the role server-side", async () => {
    const { admin } = makeAdmin({
      preferenceRows: [{ user_id: "pm@groundwork.test", digest_enabled: true }],
      taskRows: BASE_TASK_ROWS,
    });
    admin.auth.getUser = vi.fn(async (token: string) =>
      token === "pm-jwt"
        ? { data: { user: pmUser() }, error: null }
        : { data: { user: null }, error: null },
    );
    const sender = captureSender();
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role", RESEND_API_KEY: "test-only-not-a-secret" },
      sender,
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(testPost("Bearer pm-jwt"), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { entries: Array<{ recipient: string; outcome: string }>; openCount: number } };
    expect(body.ok).toBe(true);
    expect(admin.auth.getUser).toHaveBeenCalledWith("pm-jwt");
    expect(body.report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "sent" },
    ]);
    expect(body.report.openCount).toBe(2);
    expect(sender.seen).toHaveLength(1);
  });

  it("staff are 403-unauthorized (the role is the server's, not the client's claim)", async () => {
    const { admin } = makeAdmin();
    admin.auth.getUser = vi.fn(async () => ({ data: { user: staffUser() }, error: null }));
    const deps = makeDeps(admin, { now: () => `${TODAY}T08:00:00.000Z` });
    const response = await handleDailyDigestRequest(testPost("Bearer staff-jwt"), deps);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { ok: boolean; reason: string };
    expect(body.reason).toBe("unauthorized");
  });

  it("no bearer or an invalid JWT is 401; a disabled (banned) account is 401 too", async () => {
    const { admin } = makeAdmin();
    admin.auth.getUser = vi.fn(async (token: string) =>
      token === "banned-jwt"
        ? { data: { user: pmUser({ banned_until: "2027-01-01T00:00:00.000Z" }) }, error: null }
        : { data: { user: null }, error: null },
    );
    const deps = makeDeps(admin, { now: () => `${TODAY}T08:00:00.000Z` });
    const noAuth = await handleDailyDigestRequest(
      new Request("https://fn.test/daily-digest", {
        method: "POST",
        body: JSON.stringify({ mode: "test" }),
      }),
      deps,
    );
    expect(noAuth.status).toBe(401);
    const badJwt = await handleDailyDigestRequest(testPost("Bearer garbage"), deps);
    expect(badJwt.status).toBe(401);
    const banned = await handleDailyDigestRequest(testPost("Bearer banned-jwt"), deps);
    expect(banned.status).toBe(401);
  });

  it("a digest-off PM still gets 200 with the recorded digest-off skip (a skip is an outcome, not an error)", async () => {
    const { admin } = makeAdmin({
      preferenceRows: [{ user_id: "pm@groundwork.test", digest_enabled: false }],
      taskRows: BASE_TASK_ROWS,
    });
    admin.auth.getUser = vi.fn(async () => ({ data: { user: pmUser() }, error: null }));
    const sender = captureSender();
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role", RESEND_API_KEY: "test-only-not-a-secret" },
      sender,
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(testPost("Bearer pm-jwt"), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { entries: Array<{ outcome: string; reason?: string }> } };
    expect(body.ok).toBe(true);
    expect(body.report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "skipped", reason: "digest-off" },
    ]);
  });
});

describe("daily-digest identity normalization (F-077 tester, F-025 convention)", () => {
  // F-025: every stored identity converges to trim + lowercase — the
  // preferences adapter writes notification_preferences rows keyed by
  // normalizeIdentity(user.email) (supabase-notifications.ts), and nothing
  // normalizes the email before the auth account is created. A PM whose auth
  // email carries case or padding therefore stores the row under the
  // normalized key while the handler used to look the row up by the RAW auth
  // email — the row is missed, digestEnabled resolves false, and the digest
  // silently records digest-off for a PM who opted in. These tests pin the
  // handler to the F-025 canonical key.

  function testPost(auth: string): Request {
    return new Request("https://fn.test/daily-digest", {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "test" }),
    });
  }

  it("a mixed-case auth email still finds the F-025-normalized preference row (scheduled path sends)", async () => {
    const { admin, queries } = makeAdmin({
      preferenceRows: [{ user_id: "pm@groundwork.test", digest_enabled: true }],
      taskRows: BASE_TASK_ROWS,
    });
    admin.auth.admin.listUsers = vi.fn(async () => ({
      data: {
        users: [pmUser({ id: "PM@Groundwork.test", email: "PM@Groundwork.test" })],
      },
      error: null,
    }));
    const sender = captureSender();
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role", RESEND_API_KEY: "test-only-not-a-secret" },
      sender,
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(post(), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { entries: Array<{ recipient: string; outcome: string; reason?: string }> } };
    const prefQueries = queries.filter((q) => q.table === "notification_preferences");
    expect(prefQueries).toHaveLength(1);
    // The lookup key is the F-025 canonical identity, not the raw auth email.
    expect(prefQueries[0].value).toBe("pm@groundwork.test");
    expect(body.report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "sent" },
    ]);
    expect(sender.seen[0].to).toBe("pm@groundwork.test");
  });

  it("a padded mixed-case auth email is normalized on the test path too (send and lookup)", async () => {
    const { admin, queries } = makeAdmin({
      preferenceRows: [{ user_id: "pm@groundwork.test", digest_enabled: true }],
      taskRows: BASE_TASK_ROWS,
    });
    admin.auth.getUser = vi.fn(async () => ({
      data: { user: pmUser({ id: " PM@Groundwork.test ", email: " PM@Groundwork.test " }) },
      error: null,
    }));
    const sender = captureSender();
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role", RESEND_API_KEY: "test-only-not-a-secret" },
      sender,
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(testPost("Bearer pm-jwt"), deps);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: { entries: Array<{ recipient: string; outcome: string; reason?: string }> } };
    const prefQueries = queries.filter((q) => q.table === "notification_preferences");
    expect(prefQueries).toHaveLength(1);
    expect(prefQueries[0].value).toBe("pm@groundwork.test");
    expect(body.report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "sent" },
    ]);
    expect(sender.seen[0].to).toBe("pm@groundwork.test");
  });
});

describe("daily-digest caller authorization (F-077 tester, Amendment 2026-11-30)", () => {
  // create-staff's caller gate reads app_metadata ONLY: user_metadata is
  // self-editable by the signed-in user (Supabase self-service profile
  // update), so it can never authorize a privileged action. The digest
  // handler's 403 gate used roleOf()'s display fallback (app_metadata.role
  // ?? user_metadata.role), so a caller whose app_metadata.role is UNSET
  // could pass the PM gate by self-setting user_metadata.role — the exact
  // escalation the amendment forbids. The test path pins app_metadata-only.

  function testPost(auth: string): Request {
    return new Request("https://fn.test/daily-digest", {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "test" }),
    });
  }

  it("a caller with NO app_metadata.role who self-sets user_metadata.role is 403 — the gate is app_metadata-only", async () => {
    const { admin } = makeAdmin({
      preferenceRows: [{ user_id: "gardener@groundwork.test", digest_enabled: true }],
      taskRows: BASE_TASK_ROWS,
    });
    admin.auth.getUser = vi.fn(async () => ({
      data: {
        user: {
          id: "gardener@groundwork.test",
          email: "gardener@groundwork.test",
          app_metadata: {},
          user_metadata: { role: "property-manager" },
        },
      },
      error: null,
    }));
    const sender = captureSender();
    const deps = makeDeps(admin, {
      env: { SUPABASE_ADMIN_KEY: "test-only-service-role", RESEND_API_KEY: "test-only-not-a-secret" },
      sender,
      now: () => `${TODAY}T08:00:00.000Z`,
    });
    const response = await handleDailyDigestRequest(testPost("Bearer staff-jwt"), deps);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe("unauthorized");
    expect(sender.seen).toHaveLength(0);
  });
});
