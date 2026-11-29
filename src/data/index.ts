import { createSupabaseData } from "./supabase";
import { createStubData } from "./stub";
import type { DataProviderConfig, GroundworkData } from "./types";

export type {
  DataProviderConfig,
  GroundworkAccounts,
  GroundworkAuth,
  GroundworkCreateAccountResult,
  GroundworkData,
  GroundworkListAccountsResult,
  GroundworkNewAccount,
  GroundworkRole,
  GroundworkSession,
  GroundworkSetAccountEnabledResult,
  GroundworkSignInResult,
  GroundworkUser,
} from "./types";
export { GROUNDWORK_ROLES } from "./types";

export type DataProviderName = "stub" | "supabase";

/**
 * Supabase is selected only when BOTH env values are present (F-001 spec);
 * anything else — including the E2E harness setting only GROUNDWORK_DATA_URL
 * — resolves to the deterministic stub.
 */
export function resolveDataProviderName(
  config: DataProviderConfig,
): DataProviderName {
  return config.supabaseUrl && config.supabaseAnonKey ? "supabase" : "stub";
}

export function createDataLayer(config: DataProviderConfig): GroundworkData {
  return resolveDataProviderName(config) === "supabase"
    ? createSupabaseData(config)
    : createStubData();
}

/**
 * The app's single data-layer instance, selected from Vite env at boot.
 * The stub ignores GROUNDWORK_DATA_URL for now (see types.ts), so the app
 * boots cleanly with or without it.
 */
export const data: GroundworkData = createDataLayer({
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL,
  supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
  backendUrl:
    import.meta.env.VITE_GROUNDWORK_DATA_URL ??
    import.meta.env.GROUNDWORK_DATA_URL,
});
