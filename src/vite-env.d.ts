/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** Vite-exposed spelling of the isolated-data-dir hook (M0 plan Task 5
   * Step 1). The process-level GROUNDWORK_DATA_URL is only visible to client
   * code when exposed via VITE_ or a .env entry; read defensively either way. */
  readonly VITE_GROUNDWORK_DATA_URL?: string;
  readonly GROUNDWORK_DATA_URL?: string;
  /** F-076 (§7.10(b)): the VAPID public key for web-push subscriptions —
   * env/deploy-side only, never committed (secret-scan enforces). */
  readonly VITE_VAPID_PUBLIC_KEY?: string;
}
