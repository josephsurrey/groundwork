// Edge function: notify-assignment (F-076) — §7.10(b) web push for
// assignment/claim-worthy new tasks. Deployed only through the gated
// pipeline (design doc §7.13 analogue); the VAPID keypair and the
// service-role key are function env config read at runtime and never
// embedded in this source or the app bundle. Deploy steps (human setup):
//   supabase secrets set VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private>
//   supabase secrets set SUPABASE_ADMIN_KEY=<the project's service-role key>
//   supabase secrets set NOTIFY_WEBHOOK_SECRET=<secret>   (locks the trigger)
// then deploy this function and configure the deploy-side database webhook
// that maps the task_events insert to the handler's event shape.
//
// The request contract, validation, and authorization live in ./handler.ts
// (environment-neutral, exercised from the web test suite with injected
// doubles — the gates have no Deno runtime).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { handleNotifyAssignmentRequest } from "./handler.ts";

// F-076 rework (PM note a, made loud): until NOTIFY_WEBHOOK_SECRET is set
// the endpoint accepts unauthenticated POSTs — the deliberate local-dev
// affordance handler.ts pins (a wrong bearer is 401 once the secret is set).
// The posture must be visible at runtime, not only in this file's header:
// deploy enablement MUST set the secret before the function serves traffic.
if (Deno.env.get("NOTIFY_WEBHOOK_SECRET") === undefined) {
  console.warn(
    "[notify-assignment] NOTIFY_WEBHOOK_SECRET is unset — accepting " +
      "unauthenticated POSTs (local-dev affordance only). Deploy " +
      "enablement must set it: supabase secrets set NOTIFY_WEBHOOK_SECRET=<secret>",
  );
}

Deno.serve((request) =>
  handleNotifyAssignmentRequest(request, {
    env: { get: (name) => Deno.env.get(name) },
    createAdminClient: (url, serviceRoleKey) =>
      createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    createSender: ({ publicKey, privateKey }) => ({
      async send(subscription, payload) {
        try {
          await webpush.sendNotification(
            {
              endpoint: subscription.endpoint,
              keys: { p256dh: subscription.p256dh, auth: subscription.auth },
            },
            JSON.stringify(payload),
            {
              vapidDetails: {
                subject: "mailto:grounds@groundwork.test",
                publicKey,
                privateKey,
              },
            },
          );
          return { ok: true };
        } catch (error) {
          // WebPushError carries the push service's HTTP status; 404/410
          // make the core prune the subscription (deliverable 3).
          const status = (error as { statusCode?: unknown }).statusCode;
          return {
            ok: false,
            statusCode: typeof status === "number" ? status : undefined,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      },
    }),
    log: (message) => console.error("[notify-assignment]", message),
  }),
);
