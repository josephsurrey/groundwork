import { createClient as createSupabaseJsClient } from "@supabase/supabase-js";
import type {
  DataProviderConfig,
  GroundworkAccounts,
  GroundworkCreateAccountResult,
  GroundworkCreateTaskResult,
  GroundworkData,
  GroundworkListAccountsResult,
  GroundworkListRecentTasksResult,
  GroundworkRole,
  GroundworkSession,
  GroundworkSetAccountEnabledResult,
  GroundworkSignInResult,
  GroundworkTask,
  GroundworkTaskLocation,
  GroundworkTaskResident,
  GroundworkTasks,
} from "./types";
import { DEFAULT_VILLAGE_KEY, GROUNDWORK_ROLES } from "./types";
import { TASK_LOCATION_SOURCES, validateNewTask } from "./task-validation";

/**
 * The slice of supabase-js the adapter uses, declared structurally so tests
 * can inject a deterministic mock client (F-002 spec: no network in tests).
 * The real @supabase/supabase-js client satisfies this shape.
 */
export interface SupabaseAuthClient {
  auth: {
    signInWithPassword(credentials: {
      email: string;
      password: string;
    }): Promise<{
      data: { session: SupabaseAuthSession | null };
      error: SupabaseAuthErrorLike | null;
    }>;
    signOut(): Promise<{ error: SupabaseAuthErrorLike | null }>;
    getSession(): Promise<{
      data: { session: SupabaseAuthSession | null };
      error: SupabaseAuthErrorLike | null;
    }>;
    onAuthStateChange(
      callback: (event: string, session: SupabaseAuthSession | null) => void,
    ): { data: { subscription: { unsubscribe(): void } } };
  };
}

export interface SupabaseAuthSession {
  user: {
    email?: string;
    /** Admin-only (never self-editable) — the role authorization source. */
    app_metadata?: Record<string, unknown>;
    user_metadata?: Record<string, unknown>;
  };
  /** The caller's JWT; sent to the create-staff function (F-003). */
  access_token?: string;
}

interface SupabaseAuthErrorLike {
  message: string;
  status?: number;
}

/** The private photo bucket this adapter uploads to (F-007; migration 0001). */
const TASK_PHOTO_BUCKET = "task-photos";

/**
 * The tasks-table row this adapter writes and reads (column names per
 * supabase/migrations/0001_tasks.sql).
 */
export interface SupabaseTaskRow {
  id: string;
  village_key: string;
  description: string;
  photo_refs: string[] | null;
  location_source: string | null;
  location_lat: number | null;
  location_lon: number | null;
  location_accuracy_m: number | null;
  location_note: string | null;
  status: string | null;
  resident_unit: string | null;
  resident_lumin_ref: string | null;
  resident_requester_name: string | null;
  created_by: string | null;
  created_at: string | null;
}

/** The tasks-table row this adapter writes (migration 0001). */
export interface SupabaseTasksInsert {
  id: string;
  village_key: string;
  description: string;
  photo_refs: string[];
  location_source: string;
  location_lat: number | null;
  location_lon: number | null;
  location_accuracy_m: number | null;
  location_note: string | null;
  status: string;
  resident_unit: string | null;
  resident_lumin_ref: string | null;
  resident_requester_name: string | null;
  created_by: string;
  created_at: string;
}

/**
 * The slice of the tasks query builder this adapter uses, declared
 * structurally (thenable, like the real supabase-js PostgrestFilterBuilder)
 * so tests can inject a deterministic mock.
 */
export interface SupabaseTasksSelectQuery
  extends PromiseLike<{
    data: SupabaseTaskRow[] | null;
    error: SupabaseAuthErrorLike | null;
  }> {
  eq(column: string, value: string): SupabaseTasksSelectQuery;
  order(
    column: string,
    options: { ascending?: boolean },
  ): SupabaseTasksSelectQuery;
  limit(count: number): SupabaseTasksSelectQuery;
}

export interface SupabaseTasksTable {
  insert(row: SupabaseTasksInsert): PromiseLike<{
    error: SupabaseAuthErrorLike | null;
  }>;
  select(): SupabaseTasksSelectQuery;
}

/** The slice of supabase-js Storage this adapter uses (photo upload, F-007). */
export interface SupabaseStorageBucket {
  upload(
    path: string,
    body: Uint8Array,
    options?: { contentType?: string },
  ): Promise<{
    data: { path: string } | null;
    error: SupabaseAuthErrorLike | null;
  }>;
}

export interface SupabaseStorageClient {
  from(bucket: string): SupabaseStorageBucket;
}

const signedOut = (message: string) =>
  ({ ok: false, reason: "unauthorized", message }) as const;

/**
 * Task ids are generated client-side so photo storage paths can include
 * them before the row is inserted. crypto.randomUUID requires a secure
 * context; the fallback keeps plain-http LAN deployments working.
 */
function newTaskId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `task-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Storage path: village/task/photo — village-scoped from the start (§7.15). */
function taskPhotoPath(
  taskId: string,
  index: number,
  filename: string,
): string {
  const safe = filename.trim().replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${DEFAULT_VILLAGE_KEY}/${taskId}/${index + 1}-${safe.length > 0 ? safe : "photo"}`;
}

function locationFromRow(row: SupabaseTaskRow): GroundworkTaskLocation {
  const source =
    TASK_LOCATION_SOURCES.find((candidate) => candidate === row.location_source) ??
    "none";
  const location: GroundworkTaskLocation = { source };
  if (row.location_lat !== null) location.lat = row.location_lat;
  if (row.location_lon !== null) location.lon = row.location_lon;
  if (row.location_accuracy_m !== null) location.accuracyM = row.location_accuracy_m;
  if (row.location_note !== null) location.note = row.location_note;
  return location;
}

function residentFromRow(row: SupabaseTaskRow): GroundworkTaskResident | undefined {
  const resident: GroundworkTaskResident = {};
  if (row.resident_unit !== null) resident.unit = row.resident_unit;
  if (row.resident_lumin_ref !== null) resident.luminRef = row.resident_lumin_ref;
  if (row.resident_requester_name !== null) {
    resident.requesterName = row.resident_requester_name;
  }
  return Object.keys(resident).length > 0 ? resident : undefined;
}

/** Maps a tasks-table row to the seam's GroundworkTask. Nullable columns map
 * to absent fields; unknown location sources map to "none" (the schema
 * default). status is "new" until M3 ships transitions and extends this
 * mapping with them. */
function rowToTask(row: SupabaseTaskRow): GroundworkTask {
  return {
    id: row.id,
    villageKey: row.village_key,
    description: row.description,
    photoRefs: row.photo_refs ?? [],
    location: locationFromRow(row),
    status: "new",
    resident: residentFromRow(row),
    createdBy: row.created_by ?? "",
    createdAt: row.created_at ?? "",
  };
}

/**
 * The full structural client: auth (above) plus the PostgREST and Storage
 * slices the task methods use (F-007). The real supabase-js client
 * satisfies this shape.
 */
export interface SupabaseDataClient extends SupabaseAuthClient {
  from(table: string): SupabaseTasksTable;
  storage: SupabaseStorageClient;
}

export interface SupabaseAdapterDeps {
  /** Injectable for tests; defaults to the real supabase-js createClient. */
  createClient?: (supabaseUrl: string, anonKey: string) => SupabaseDataClient;
  /** Injectable for tests; defaults to global fetch (F-003 edge calls). */
  fetchFn?: typeof fetch;
}

/**
 * Supabase-backed provider (F-002): email + password sign-in via
 * supabase-js Auth (design doc §7.12 — app-managed accounts, no Google
 * sign-in). Selected only when VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY
 * are both present — selection lives in src/data/index.ts, and the env
 * values stay outside the repo (secret-scan enforces).
 *
 * supabase-js persists its own session (device-local by default), so the
 * adapter does not add a second persistence layer. Roles are read from
 * app_metadata — admin-only, written by the create-staff function, and the
 * same authoritative source the function authorizes against (Amendment
 * 2026-11-30; user_metadata is self-editable, so its role is display-only).
 * The user_metadata fallback covers accounts created by hand in the
 * Supabase dashboard. Disabled accounts cannot sign in through Supabase
 * Auth at all, so any session that resolves is treated as enabled.
 */
export function createSupabaseData(
  config: DataProviderConfig,
  deps: SupabaseAdapterDeps = {},
): GroundworkData {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error(
      "Supabase data provider selected without VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY",
    );
  }

  const createClient =
    deps.createClient ??
    ((url: string, anonKey: string) =>
      // The real supabase-js client satisfies this structural slice, but
      // comparing its full builder generics against it instantiates
      // excessively deep — cast at this single boundary instead.
      createSupabaseJsClient(url, anonKey) as unknown as SupabaseDataClient);
  const client = createClient(config.supabaseUrl, config.supabaseAnonKey);
  const fetchFn = deps.fetchFn ?? fetch;
  // Captured so narrowing survives into the closures below.
  const supabaseUrl = config.supabaseUrl;
  const supabaseAnonKey = config.supabaseAnonKey;

  function roleFromMetadata(value: unknown): GroundworkRole {
    return GROUNDWORK_ROLES.find((role) => role === value) ?? "gardening-team";
  }

  function mapSession(sbSession: SupabaseAuthSession): GroundworkSession {
    const email = sbSession.user.email ?? "";
    const appMetadata = sbSession.user.app_metadata ?? {};
    const metadata = sbSession.user.user_metadata ?? {};
    const rawName = metadata.display_name;
    const displayName =
      typeof rawName === "string" && rawName.trim().length > 0
        ? rawName.trim()
        : email.split("@")[0];
    return {
      user: {
        email,
        displayName,
        // app_metadata is the authoritative role source (Amendment
        // 2026-11-30): user_metadata.role is self-editable and only a
        // display fallback for hand-created dashboard accounts.
        role: roleFromMetadata(appMetadata.role ?? metadata.role),
        enabled: true,
      },
    };
  }

  /**
   * Calls the deployed create-staff edge function (F-003). The caller's own
   * JWT authorizes the request; the function re-verifies the property-manager
   * role server-side and uses its env-configured admin key — no privileged
   * credential ever reaches the browser. Responses mirror the seam's result
   * shapes exactly.
   */
  async function callCreateStaff(
    payload: Record<string, unknown>,
  ): Promise<
    | GroundworkCreateAccountResult
    | GroundworkListAccountsResult
    | GroundworkSetAccountEnabledResult
  > {
    const { data } = await client.auth.getSession();
    const token = data.session?.access_token;
    if (typeof token !== "string" || token.length === 0) {
      return {
        ok: false,
        reason: "unauthorized",
        message: "Sign in as the property manager to manage staff accounts",
      };
    }
    try {
      const response = await fetchFn(
        `${supabaseUrl}/functions/v1/create-staff`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            apikey: supabaseAnonKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );
      const body: unknown = await response.json();
      if (
        body === null ||
        typeof body !== "object" ||
        typeof (body as { ok?: unknown }).ok !== "boolean"
      ) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Account service returned an unexpected response (HTTP ${response.status})`,
        };
      }
      return body as
        | GroundworkCreateAccountResult
        | GroundworkListAccountsResult
        | GroundworkSetAccountEnabledResult;
    } catch {
      return {
        ok: false,
        reason: "unavailable",
        message: "The account service is unavailable",
      };
    }
  }

  const accounts: GroundworkAccounts = {
    listAccounts: () =>
      callCreateStaff({ action: "list" }) as Promise<GroundworkListAccountsResult>,
    createAccount: (input) =>
      callCreateStaff({
        action: "create",
        email: input.email,
        password: input.password,
        displayName: input.displayName,
        role: input.role,
      }) as Promise<GroundworkCreateAccountResult>,
    setAccountEnabled: (id, enabled) =>
      callCreateStaff({
        action: "set-enabled",
        id,
        enabled,
      }) as Promise<GroundworkSetAccountEnabledResult>,
  };

  /**
   * Reads the signed-in user's email, or null when signed out / unattributable.
   * getSession reads the locally persisted session — no network call — so the
   * signed-out refusal happens before any request (F-007).
   */
  async function currentEmail(): Promise<string | null> {
    const { data } = await client.auth.getSession();
    const email = data.session?.user.email;
    return typeof email === "string" && email.length > 0 ? email : null;
  }

  const tasks: GroundworkTasks = {
    async createTask(input): Promise<GroundworkCreateTaskResult> {
      const email = await currentEmail();
      if (email === null) {
        return signedOut("Sign in to capture tasks");
      }
      const validated = validateNewTask(input);
      if (!validated.ok) {
        return {
          ok: false,
          reason: "invalid-input",
          message: validated.message,
        };
      }
      const value = validated.value;
      const id = newTaskId();
      const createdAt = new Date().toISOString();
      // Photos upload before the row insert: a task row never points at a
      // missing object. A rejected insert may orphan uploaded objects —
      // acceptable, storage objects without a task row are inert.
      const photoRefs: string[] = [];
      for (const [index, photo] of value.photos.entries()) {
        const path = taskPhotoPath(id, index, photo.filename);
        const { error } = await client.storage
          .from(TASK_PHOTO_BUCKET)
          .upload(path, photo.bytes, { contentType: photo.mime });
        if (error !== null) {
          return {
            ok: false,
            reason: "unavailable",
            message: `Could not save the photo: ${error.message}`,
          };
        }
        photoRefs.push(path);
      }
      const { error } = await client.from("tasks").insert({
        id,
        village_key: DEFAULT_VILLAGE_KEY,
        description: value.description,
        photo_refs: photoRefs,
        location_source: value.location.source,
        location_lat: value.location.lat ?? null,
        location_lon: value.location.lon ?? null,
        location_accuracy_m: value.location.accuracyM ?? null,
        location_note: value.location.note ?? null,
        status: "new",
        resident_unit: value.resident?.unit ?? null,
        resident_lumin_ref: value.resident?.luminRef ?? null,
        resident_requester_name: value.resident?.requesterName ?? null,
        created_by: email,
        created_at: createdAt,
      });
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not save the task: ${error.message}`,
        };
      }
      return {
        ok: true,
        task: {
          id,
          villageKey: DEFAULT_VILLAGE_KEY,
          description: value.description,
          photoRefs,
          location: value.location,
          status: "new",
          resident: value.resident,
          createdBy: email,
          createdAt,
        },
      };
    },

    async listRecentTasks(limit): Promise<GroundworkListRecentTasksResult> {
      const { data } = await client.auth.getSession();
      if (data.session === null) {
        return signedOut("Sign in to see recent tasks");
      }
      const bounded = Number.isFinite(limit)
        ? Math.max(0, Math.floor(limit))
        : 0;
      const { data: rows, error } = await client
        .from("tasks")
        .select()
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .order("created_at", { ascending: false })
        .limit(bounded);
      if (error !== null) {
        return {
          ok: false,
          reason: "unavailable",
          message: `Could not load tasks: ${error.message}`,
        };
      }
      return { ok: true, tasks: (rows ?? []).map(rowToTask) };
    },
  };

  return {
    accounts,
    tasks,
    auth: {
      async signIn(email, password): Promise<GroundworkSignInResult> {
        const { data, error } = await client.auth.signInWithPassword({
          email,
          password,
        });
        if (error !== null) {
          // A 4xx from the auth endpoint means the credentials or account
          // were rejected (unknown email, wrong password, unconfirmed or
          // banned account) — same user-facing reason as the stub.
          if (
            typeof error.status === "number" &&
            error.status >= 400 &&
            error.status < 500
          ) {
            return {
              ok: false,
              reason: "invalid-credentials",
              message: "Invalid email or password",
            };
          }
          return {
            ok: false,
            reason: "unavailable",
            message: `Sign-in is unavailable: ${error.message}`,
          };
        }
        if (data.session === null) {
          return {
            ok: false,
            reason: "unavailable",
            message: "Sign-in returned no session",
          };
        }
        return { ok: true, session: mapSession(data.session) };
      },

      async signOut(): Promise<void> {
        await client.auth.signOut();
      },

      async getSession(): Promise<GroundworkSession | null> {
        const { data } = await client.auth.getSession();
        return data.session === null ? null : mapSession(data.session);
      },

      onAuthChange(listener): () => void {
        const { data } = client.auth.onAuthStateChange(
          (_event, sbSession) => {
            listener(sbSession === null ? null : mapSession(sbSession));
          },
        );
        return () => {
          data.subscription.unsubscribe();
        };
      },
    },
  };
}
