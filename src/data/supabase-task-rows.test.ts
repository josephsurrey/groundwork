import { describe, expect, it, vi } from "vitest";
import { insertTaskEvent, readTaskRow, updateTaskRow } from "./supabase-task-rows";
import { TASK_LIFECYCLE_MESSAGES } from "./task-validation";
import type {
  SupabaseDataClient,
  SupabaseTaskRow,
  SupabaseTasksSelectQuery,
  SupabaseTasksUpdateQuery,
} from "./supabase";
import { DEFAULT_VILLAGE_KEY } from "./types";

// F-061 (PROP-35): the task-rows shard's mapped failure paths — the read
// error (unavailable), the empty/degenerate result lists (not-found), and
// the insert/update error mapping. Fixture shapes verified against the
// adapter's real client usage in this file (AC 4).

function row(overrides: Partial<SupabaseTaskRow> = {}): SupabaseTaskRow {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    village_key: DEFAULT_VILLAGE_KEY,
    description: "Trim the hedge by villa 4",
    photo_refs: [],
    location_source: "none",
    location_lat: null,
    location_lon: null,
    location_accuracy_m: null,
    location_note: null,
    status: "new",
    team: null,
    specialty_tags: [],
    owner_id: null,
    zone_id: null,
    schedule_id: null,
    generation_run_id: null,
    scheduled_for: null,
    resident_unit: null,
    resident_lumin_ref: null,
    resident_requester_name: null,
    created_by: "gardener@groundwork.test",
    created_at: "2026-11-30T09:00:00.000Z",
    ...overrides,
  };
}

interface RowClientOptions {
  rows?: SupabaseTaskRow[] | null;
  readError?: { message: string };
  updateError?: { message: string };
  insertError?: { message: string };
}

/** Minimal mock client covering exactly what this shard touches: the
 * tasks select/update pair and the task_events insert. */
function rowClient(options: RowClientOptions = {}) {
  const readResult = {
    data: options.rows === undefined ? null : options.rows,
    error: options.readError ?? null,
  };
  const selectQuery: SupabaseTasksSelectQuery = {
    eq: vi.fn(() => selectQuery),
    order: vi.fn(() => selectQuery),
    limit: vi.fn(() => selectQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(readResult).then(onFulfilled, onRejected),
  };
  const updateResult = { error: options.updateError ?? null };
  const updateQuery: SupabaseTasksUpdateQuery = {
    eq: vi.fn(() => updateQuery),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(updateResult).then(onFulfilled, onRejected),
  };
  const insert = vi.fn(async () => ({
    error: options.insertError ?? null,
  }));
  const from = vi.fn((table: string) =>
    table === "task_events"
      ? { insert }
      : { select: () => selectQuery, update: () => updateQuery },
  );
  return {
    client: {
      from: from as unknown as SupabaseDataClient["from"],
    } as unknown as SupabaseDataClient,
    insert,
    selectQuery,
    updateQuery,
  };
}

describe("supabase-task-rows readTaskRow", () => {
  it("returns the single village-scoped row", async () => {
    const { client } = rowClient({ rows: [row()] });
    const result = await readTaskRow(client, row().id);
    expect(result).toEqual({ ok: true, row: row() });
  });

  it("maps a null result list to not-found", async () => {
    const { client } = rowClient({ rows: null });
    const result = await readTaskRow(client, "missing");
    expect(result).toEqual({
      ok: false,
      reason: "not-found",
      message: TASK_LIFECYCLE_MESSAGES.taskNotFound,
    });
  });

  it("maps an empty result list to not-found", async () => {
    const { client } = rowClient({ rows: [] });
    const result = await readTaskRow(client, "missing");
    expect(result).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("maps a read error to unavailable with the provider message", async () => {
    const { client } = rowClient({ readError: { message: "rls denied" } });
    const result = await readTaskRow(client, row().id);
    expect(result).toEqual({
      ok: false,
      reason: "unavailable",
      message: "Could not load the task: rls denied",
    });
  });
});

describe("supabase-task-rows insertTaskEvent", () => {
  it("inserts the village-scoped event columns and reports ok", async () => {
    const { client, insert } = rowClient();
    const result = await insertTaskEvent(client, {
      id: "event-1",
      taskId: row().id,
      type: "claimed",
      actorId: "gardener@groundwork.test",
      at: "2026-11-30T09:00:00.000Z",
      payload: { ownerId: "gardener@groundwork.test" },
    });
    expect(result).toEqual({ ok: true });
    expect(insert).toHaveBeenCalledWith({
      id: "event-1",
      task_id: row().id,
      village_key: DEFAULT_VILLAGE_KEY,
      type: "claimed",
      actor_id: "gardener@groundwork.test",
      at: "2026-11-30T09:00:00.000Z",
      payload: { ownerId: "gardener@groundwork.test" },
    });
  });

  it("maps an insert error to the event-save failure message", async () => {
    const { client } = rowClient({ insertError: { message: "rls denied" } });
    const result = await insertTaskEvent(client, {
      id: "event-1",
      taskId: row().id,
      type: "claimed",
      actorId: "gardener@groundwork.test",
      at: "2026-11-30T09:00:00.000Z",
      payload: {},
    });
    expect(result).toEqual({
      ok: false,
      message: "Could not save the task event: rls denied",
    });
  });
});

describe("supabase-task-rows updateTaskRow", () => {
  it("applies the change village-scoped to the row and reports ok", async () => {
    const { client, updateQuery } = rowClient();
    const result = await updateTaskRow(client, row().id, { status: "done" });
    expect(result).toEqual({ ok: true });
    expect(updateQuery.eq).toHaveBeenCalledWith("id", row().id);
    expect(updateQuery.eq).toHaveBeenCalledWith(
      "village_key",
      DEFAULT_VILLAGE_KEY,
    );
  });

  it("maps an update error to the task-update failure message", async () => {
    const { client } = rowClient({ updateError: { message: "rls denied" } });
    const result = await updateTaskRow(client, row().id, { status: "done" });
    expect(result).toEqual({
      ok: false,
      message: "Could not update the task: rls denied",
    });
  });
});
