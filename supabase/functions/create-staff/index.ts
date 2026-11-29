// Edge function: create-staff (F-003) — staff account management for the
// property manager. Deployed only through the gated pipeline (design doc
// §7.13 analogue); the privileged admin key is read from function env config
// at runtime and never embedded in this source or the app bundle. Deploy
// step (human setup): supabase secrets set STAFF_ADMIN_KEY=<project admin
// key>, then deploy this function.
//
// The request contract, handling, and authorization all live in ./handler.ts
// (environment-neutral, imported from src by the web test suite — the gates
// have no Deno runtime). Authorization model (Amendment 2026-11-30): the
// caller must carry app_metadata.role === "property-manager"; user_metadata
// is self-editable by the signed-in user and never authorizes anything.
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleCreateStaffRequest } from "./handler.ts";

Deno.serve((request) =>
  handleCreateStaffRequest(request, {
    env: { get: (name) => Deno.env.get(name) },
    createAdminClient: (url, adminKey) =>
      createClient(url, adminKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
  }),
);
