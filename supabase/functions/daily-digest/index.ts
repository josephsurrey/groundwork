// Edge function: daily-digest (F-077) — §7.10(c) the daily email digest to
// the PM (open/overdue counts). Deployed only through the gated pipeline
// (design doc §7.13 analogue); the provider API key and the service-role key
// are function env config read at runtime and never embedded in this source
// or the app bundle (secret-scan enforces). Deploy steps (human setup):
//   supabase secrets set SUPABASE_ADMIN_KEY=<the project's service-role key>
//   supabase secrets set RESEND_API_KEY=<key> RESEND_FROM=<verified sender>
//   supabase secrets set DIGEST_WEBHOOK_SECRET=<secret>   (locks the trigger)
// then deploy this function and schedule the deploy-side cron (pg_cron +
// pg_net) to POST it daily — the scheduled trigger; the settings screen's
// PM-only "send test digest" hits the same function with { mode: "test" }.
//
// Until RESEND_API_KEY is set the run records `skipped: no-provider` for
// every recipient and the path stays green (spec deliverable 4 — the team
// never stalls on human setup, §8). Until DIGEST_WEBHOOK_SECRET is set the
// scheduled endpoint accepts unauthenticated POSTs — the deliberate
// local-dev affordance handler.ts pins (a wrong bearer is 401 once the
// secret is set); the posture is visible at runtime, not only in this
// header (the F-076 rework's loudness rule).
//
// The request contract, authorization, and wiring live in ./handler.ts
// (environment-neutral, exercised from the web test suite with injected
// doubles — the gates have no Deno runtime).
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleDailyDigestRequest } from "./handler.ts";
import { createResendEmailSender } from "../../../src/notify/email-sender";

if (Deno.env.get("DIGEST_WEBHOOK_SECRET") === undefined) {
  console.warn(
    "[daily-digest] DIGEST_WEBHOOK_SECRET is unset — accepting " +
      "unauthenticated scheduled POSTs (local-dev affordance only). Deploy " +
      "enablement must set it: supabase secrets set DIGEST_WEBHOOK_SECRET=<secret>",
  );
}

Deno.serve((request) =>
  handleDailyDigestRequest(request, {
    env: { get: (name) => Deno.env.get(name) },
    createAdminClient: (url, serviceRoleKey) =>
      createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    createSender: ({ apiKey, from }) => createResendEmailSender({ apiKey, from }),
    log: (message) => console.error("[daily-digest]", message),
  }),
);
