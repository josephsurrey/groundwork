import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkTaskEvent } from "./types";
import { TASK_LIFECYCLE_MESSAGES } from "./task-validation";
import type {
  SupabaseDataClient,
  SupabaseTaskRow,
  SupabaseTasksUpdate,
} from "./supabase-client";

/** Reads one village-scoped task row, or refuses with not-found. */
export async function readTaskRow(
  client: SupabaseDataClient,
  id: string,
): Promise<
  | { ok: true; row: SupabaseTaskRow }
  | { ok: false; reason: "not-found" | "unavailable"; message: string }
> {
  const { data: rows, error } = await client
    .from("tasks")
    .select()
    .eq("id", id)
    .eq("village_key", DEFAULT_VILLAGE_KEY);
  if (error !== null) {
    return {
      ok: false,
      reason: "unavailable",
      message: `Could not load the task: ${error.message}`,
    };
  }
  const row = (rows ?? [])[0];
  return row === undefined
    ? {
        ok: false,
        reason: "not-found",
        message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
      }
    : { ok: true, row };
}

/**
 * Inserts one lifecycle event row (§7.4). Event-first ordering in the
 * mutations: §7.5's who-marked-done record (and every transition record)
 * must never be lost, so the event lands before the status change; a
 * failed status update then leaves an event without a transition, which
 * queue views ignore because they read the tasks table.
 */
export async function insertTaskEvent(
  client: SupabaseDataClient,
  event: GroundworkTaskEvent,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { error } = await client.from("task_events").insert({
    id: event.id,
    task_id: event.taskId,
    village_key: DEFAULT_VILLAGE_KEY,
    type: event.type,
    actor_id: event.actorId,
    at: event.at,
    payload: event.payload,
  });
  return error === null
    ? { ok: true }
    : { ok: false, message: `Could not save the task event: ${error.message}` };
}

/** Applies one lifecycle update to the village-scoped task row. */
export async function updateTaskRow(
  client: SupabaseDataClient,
  id: string,
  changes: SupabaseTasksUpdate,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { error } = await client
    .from("tasks")
    .update(changes)
    .eq("id", id)
    .eq("village_key", DEFAULT_VILLAGE_KEY);
  return error === null
    ? { ok: true }
    : { ok: false, message: `Could not update the task: ${error.message}` };
}
