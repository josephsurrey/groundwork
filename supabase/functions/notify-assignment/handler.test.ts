import { describe, expect, it, vi } from "vitest";
import { handleNotifyAssignmentRequest } from "./handler";
import type { NotifyAdminClient, NotifyAssignmentDeps } from "./handler";
import type { NotifyPushReport, PushSender } from "../../../src/notify/notify-assignment";
import { createRecordingPushSender } from "../../../src/notify/notify-assignment";

// F-076 send-path server side (deliverable 3): the edge function's request
// contract, validation, and wiring, exercised from the web test suite with
// injected doubles (the create-staff precedent — the gates have no Deno
// runtime). The deployed wrapper (index.ts) is the only Deno-only piece.

const GARDENER = "gardener@groundwork.test";
const SUB_ROW = {
  id: "sub-1",
  user_id: GARDENER,
  village_key: "village-1",
  endpoint: "https://push.example.test/send/sub-1",
  p256dh: "key-1",
  auth: "auth-1",
  created_at: "2026-12-11T00:00:00.000Z",
};

/** Scripted admin client serving the two tables the handler reads. */
function makeAdminFixture(options: {
  preferenceRows?: Array<{ user_id: string; team_queue_push: boolean }>;
  subscriptionRows?: Array<Record<string, unknown>>;
  readError?: { message: string } | null;
} = {}) {
  const deletedIds: string[] = [];
  const queries: Array<{ table: string; column: string; value: string }> = [];
  const admin: NotifyAdminClient = {
    from(table: string) {
      return {
        select() {
          return {
            eq: async (column: string, value: string) => {
              queries.push({ table, column, value });
              if (options.readError) return { data: null, error: options.readError };
              if (table === "notification_preferences") {
                return {
                  data: (options.preferenceRows ?? []).filter(
                    (row) => row.user_id === value,
                  ) as Array<Record<string, unknown>>,
                  error: null,
                };
              }
              return {
                data: (options.subscriptionRows ?? []).filter(
                  (row) => row.user_id === value,
                ),
                error: null,
              };
            },
          };
        },
        delete() {
          return {
            eq: async (column: string, value: string) => {
              if (column === "id") deletedIds.push(value);
              return { error: null };
            },
          };
        },
      };
    },
  };
  return { admin, deletedIds, queries };
}

/** A sender double that keeps the full subscription/payload it was handed. */
function captureSender() {
  const seen: Array<{
    subscription: Parameters<PushSender["send"]>[0];
    payload: Parameters<PushSender["send"]>[1];
  }> = [];
  const sender: PushSender = {
    async send(subscription, payload) {
      seen.push({ subscription, payload });
      return { ok: true };
    },
  };
  return { sender, seen };
}

function makeDeps(options: {
  env?: Record<string, string>;
  admin?: NotifyAdminClient;
  sender?: PushSender;
  log?: (message: string) => void;
} = {}): NotifyAssignmentDeps & {
  createdClients: Array<{ url: string; key: string }>;
  createdSenders: Array<{ publicKey: string; privateKey: string }>;
} {
  const env = options.env ?? {};
  const createdClients: Array<{ url: string; key: string }> = [];
  const createdSenders: Array<{ publicKey: string; privateKey: string }> = [];
  return {
    createdClients,
    createdSenders,
    env: { get: (name) => env[name] },
    createAdminClient: (url, serviceRoleKey) => {
      createdClients.push({ url, key: serviceRoleKey });
      return options.admin ?? makeAdminFixture().admin;
    },
    createSender: (vapid) => {
      createdSenders.push(vapid);
      return options.sender ?? {
        send: async () => {
          throw new Error("sender not expected in this test");
        },
      };
    },
    log: options.log,
  };
}

const CONFIGURED_ENV = {
  SUPABASE_ADMIN_KEY: "service-role-key",
  SUPABASE_URL: "https://project.supabase.test",
  VAPID_PUBLIC_KEY: "vapid-public",
  VAPID_PRIVATE_KEY: "vapid-private",
};

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("https://fn.test/notify-assignment", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const ASSIGNMENT_BODY = {
  kind: "assigned",
  taskId: "task-0001",
  taskDescription: "Trim the hedge",
  recipients: [GARDENER],
};

describe("notify-assignment handler: the deployed contract (F-076 deliverable 3)", () => {
  it("a valid assignment POST builds the admin client from the service-role env and sends the mapped subscription", async () => {
    const { admin } = makeAdminFixture({ subscriptionRows: [SUB_ROW] });
    const { sender, seen } = captureSender();
    const deps = makeDeps({
      env: CONFIGURED_ENV,
      admin,
      sender,
    });
    const response = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      deps,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: NotifyPushReport };
    expect(body.ok).toBe(true);
    expect(body.report).toMatchObject({
      kind: "assigned",
      taskId: "task-0001",
      recipients: [GARDENER],
      sent: 1,
      skipped: [],
      pruned: [],
      errors: [],
    });
    // The service-role client bypasses RLS by design (F-074): the env key is
    // what the wrapper hands over, never the caller's.
    expect(deps.createdClients).toEqual([
      { url: "https://project.supabase.test", key: "service-role-key" },
    ]);
    expect(deps.createdSenders).toEqual([
      { publicKey: "vapid-public", privateKey: "vapid-private" },
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0].subscription).toMatchObject({
      id: "sub-1",
      userId: GARDENER,
      endpoint: SUB_ROW.endpoint,
      p256dh: "key-1",
      auth: "auth-1",
    });
    expect(seen[0].payload.route).toBe("#/task/task-0001");
  });

  it("an advisory user_agent row maps onto the subscription shape; missing fields default to empty strings", async () => {
    const { admin } = makeAdminFixture({
      subscriptionRows: [
        { ...SUB_ROW, user_agent: "iPhone PWA", endpoint: null, village_key: 5 },
      ],
    });
    const { sender, seen } = captureSender();
    await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      makeDeps({ env: CONFIGURED_ENV, admin, sender }),
    );
    expect(seen[0].subscription).toMatchObject({
      userAgent: "iPhone PWA",
      endpoint: "",
      villageKey: "",
    });
  });

  it("without VAPID env the response is ok with recorded skips and the sender is never built", async () => {
    const deps = makeDeps({
      env: { SUPABASE_ADMIN_KEY: "service-role-key" },
    });
    const response = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      deps,
    );
    const body = (await response.json()) as { ok: boolean; report: NotifyPushReport };
    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.report.sent).toBe(0);
    expect(body.report.skipped).toEqual([
      { recipient: GARDENER, reason: "push-not-configured" },
    ]);
    expect(deps.createdSenders).toEqual([]);
  });

  it("a missing service-role key is a 503-class unavailable response, never a send", async () => {
    const deps = makeDeps({ env: { VAPID_PUBLIC_KEY: "vapid-public" } });
    const response = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      deps,
    );
    expect(response.status).toBe(500);
    const body = (await response.json()) as { reason: string };
    expect(body.reason).toBe("unavailable");
    expect(deps.createdClients).toEqual([]);
  });

  it.each([
    ["unparseable json", "{not json", "Malformed request"],
    ["unknown kind", { kind: "digest", taskId: "t", recipients: [GARDENER] }, "Unknown notification kind"],
    ["missing taskId", { kind: "assigned", taskId: "  ", recipients: [GARDENER] }, "A taskId is required"],
    ["empty recipients", { kind: "assigned", taskId: "task-0001", recipients: [] }, "At least one recipient is required"],
    ["non-array recipients", { kind: "assigned", taskId: "task-0001", recipients: "gardener" }, "At least one recipient is required"],
  ])("invalid input (%s) is a 400 invalid-input response", async (_name, body, message) => {
    const response = await handleNotifyAssignmentRequest(
      post(body),
      makeDeps({ env: CONFIGURED_ENV }),
    );
    expect(response.status).toBe(400);
    const parsed = (await response.json()) as { reason: string; message: string };
    expect(parsed.reason).toBe("invalid-input");
    expect(parsed.message).toBe(message);
  });

  it("recipient identities are canonicalized (trim + lowercase, the F-025 rule)", async () => {
    const { admin, queries } = makeAdminFixture({
      subscriptionRows: [SUB_ROW],
    });
    const recording = createRecordingPushSender();
    await handleNotifyAssignmentRequest(
      post({ ...ASSIGNMENT_BODY, recipients: ["  Gardener@Groundwork.Test "] }),
      makeDeps({ env: CONFIGURED_ENV, admin, sender: recording }),
    );
    // The canonical identity is what reaches the subscription lookup and the
    // recorded send.
    expect(queries).toEqual([
      { table: "push_subscriptions", column: "user_id", value: GARDENER },
    ]);
    expect(recording.sends()[0].recipient).toBe(GARDENER);
  });

  it("the team-queue kind consults notification_preferences.team_queue_push through the admin client", async () => {
    const { admin } = makeAdminFixture({
      preferenceRows: [{ user_id: GARDENER, team_queue_push: false }],
    });
    const recording = createRecordingPushSender();
    const response = await handleNotifyAssignmentRequest(
      post({ ...ASSIGNMENT_BODY, kind: "team-queue-new-task" }),
      makeDeps({ env: CONFIGURED_ENV, admin, sender: recording }),
    );
    const body = (await response.json()) as { report: NotifyPushReport };
    expect(body.report.sent).toBe(0);
    expect(body.report.skipped).toEqual([
      { recipient: GARDENER, reason: "team-queue-push-off" },
    ]);
  });

  it("a 404 from the push service prunes the row through the admin delete", async () => {
    const { admin, deletedIds } = makeAdminFixture({
      subscriptionRows: [SUB_ROW],
    });
    const response = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      makeDeps({
        env: CONFIGURED_ENV,
        admin,
        sender: {
          send: async () => ({ ok: false, statusCode: 404, message: "gone" }),
        },
      }),
    );
    const body = (await response.json()) as { report: NotifyPushReport };
    expect(body.report.pruned).toEqual(["sub-1"]);
    expect(deletedIds).toEqual(["sub-1"]);
  });

  it("send failures are logged and reported — the response stays ok (best-effort by design, §3 line 82)", async () => {
    const log = vi.fn();
    const response = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      makeDeps({
        env: CONFIGURED_ENV,
        admin: makeAdminFixture({ subscriptionRows: [SUB_ROW] }).admin,
        sender: {
          send: async () => {
            throw new Error("network down");
          },
        },
        log,
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; report: NotifyPushReport };
    expect(body.ok).toBe(true);
    expect(body.report.errors).toEqual(["network down"]);
    expect(log).toHaveBeenCalledWith("network down");
  });

  it("a preferences read failure is reported, not thrown into the webhook", async () => {
    const { admin } = makeAdminFixture({
      readError: { message: "db offline" },
    });
    const response = await handleNotifyAssignmentRequest(
      post({ ...ASSIGNMENT_BODY, kind: "team-queue-new-task" }),
      makeDeps({ env: CONFIGURED_ENV, admin }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { report: NotifyPushReport };
    expect(body.report.errors[0]).toContain("Could not load preferences");
  });
});

describe("notify-assignment handler: transport gates (F-076)", () => {
  it("OPTIONS preflights with the CORS headers; other methods are 405", async () => {
    const deps = makeDeps({ env: CONFIGURED_ENV });
    const preflight = await handleNotifyAssignmentRequest(
      new Request("https://fn.test/notify-assignment", { method: "OPTIONS" }),
      deps,
    );
    expect(preflight.status).toBe(200);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const wrongMethod = await handleNotifyAssignmentRequest(
      new Request("https://fn.test/notify-assignment", { method: "GET" }),
      deps,
    );
    expect(wrongMethod.status).toBe(405);
  });

  it("when NOTIFY_WEBHOOK_SECRET is set, a wrong bearer is 401 and the right one passes", async () => {
    const env = { ...CONFIGURED_ENV, NOTIFY_WEBHOOK_SECRET: "s3cret" };
    const denied = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY, { authorization: "Bearer wrong" }),
      makeDeps({ env }),
    );
    expect(denied.status).toBe(401);
    const granted = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY, { authorization: "Bearer s3cret" }),
      makeDeps({ env, admin: makeAdminFixture({ subscriptionRows: [SUB_ROW] }).admin, sender: createRecordingPushSender() }),
    );
    expect(granted.status).toBe(200);
  });

  it("without NOTIFY_WEBHOOK_SECRET the endpoint stays open for local dev/E2E", async () => {
    const response = await handleNotifyAssignmentRequest(
      post(ASSIGNMENT_BODY),
      makeDeps({ env: CONFIGURED_ENV }),
    );
    expect(response.status).toBe(200);
  });
});
