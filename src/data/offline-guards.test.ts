import { describe, expect, it, vi } from "vitest";
import type {
  GroundworkLifecycleEventOutboxPayload,
  GroundworkManualConnectivity,
  OfflineStore,
} from "./types";
import {
  createInMemoryOfflineState,
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
} from "./offline";
import { STUB_FIXTURE_PASSWORD, createStubData } from "./stub";
import type { SupabaseDataClient } from "./supabase";
import { TASK_DESCRIPTION_MAX_LENGTH } from "./task-validation";
import { createSupabaseData } from "./supabase";

/**
 * F-033 tester guards (gv-tester): the offline transition paths and queue
 * boundaries the builder's suites did not cover. The builder proved offline
 * capture + offline claim on the supabase adapter; these guards prove the
 * REMAINING offline transitions (release, tags, complete-with-photo), the
 * refusal paths (permission + transition legality + validation refusals
 * enqueue NOTHING), the photo-less blobRefs boundary, the synced→failed
 * queue boundary, and the stub-side mixed-seq reload ordering risk. All
 * blob assertions are metadata/length only (text-only agreement).
 */

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

function sessionFor(
  email: string,
  role: string,
): { data: { session: unknown }; error: null } {
  return {
    data: {
      session: {
        user: {
          email,
          user_metadata: { display_name: "Test User", role },
        },
      },
    },
    error: null,
  };
}

const PM_SESSION = sessionFor("pm@groundwork.test", "property-manager");
const GARDENER_SESSION = sessionFor(
  "gardener@groundwork.test",
  "gardening-team",
);

function mockClient(
  options: {
    session?: { data: { session: unknown }; error: null };
  } = {},
) {
  const activeSession = options.session ?? PM_SESSION;
  const insert = vi.fn(() => Promise.resolve({ error: null }));
  const update = vi.fn(() => ({
    eq: () => update,
    then: (
      onFulfilled: (value: { error: null }) => unknown,
    ) => Promise.resolve({ error: null }).then(onFulfilled),
  }));
  const upload = vi.fn(() =>
    Promise.resolve({ data: { path: "default/task/1-photo.jpg" }, error: null }),
  );
  const from = vi.fn(() => ({
    insert,
    update,
    select: () => ({
      eq: () => ({
        eq: () => ({
          order: () => ({
            limit: () => Promise.resolve({ data: [], error: null }),
          }),
        }),
      }),
      order: () => Promise.resolve({ data: [], error: null }),
    }),
  }));
  const client = {
    auth: {
      signInWithPassword: vi.fn(() => Promise.resolve(activeSession)),
      signOut: vi.fn(() => Promise.resolve({ error: null })),
      getSession: vi.fn(() => Promise.resolve(activeSession)),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: vi.fn(() => ({ upload })) },
  } as unknown as SupabaseDataClient;
  return { client, from, upload };
}

function lifecyclePayload(
  record: { payload: unknown },
): GroundworkLifecycleEventOutboxPayload {
  const payload = record.payload as GroundworkLifecycleEventOutboxPayload;
  if (!("event" in payload) || !("taskAfter" in payload)) {
    throw new Error("expected a lifecycle-event payload");
  }
  return payload;
}

describe("supabase adapter offline transitions (F-033 tester guards)", () => {
  interface Options {
    connectivity?: GroundworkManualConnectivity;
    offlineStore?: OfflineStore;
    session?: { data: { session: unknown }; error: null };
  }

  function supabaseLayer(options: Options = {}) {
    const mock = mockClient({ session: options.session });
    const layer = createSupabaseData(CONFIG, {
      createClient: () => mock.client,
      offlineStore: options.offlineStore,
      connectivity: options.connectivity,
    });
    return { layer, mock };
  }

  async function offlineLayer(options: Options = {}) {
    const connectivity = options.connectivity ?? createManualConnectivity(false);
    const { layer, mock } = supabaseLayer({
      ...options,
      connectivity,
    });
    // Sign in over the (mocked) network BEFORE going offline — the session
    // is local afterwards.
    const signedIn = await layer.auth.signIn(
      "pm@groundwork.test",
      "password",
    );
    if (!signedIn.ok) throw new Error("mock sign-in refused");
    return { layer, mock, connectivity };
  }

  it("offline release: task returns to new, owner cleared, released record queued pending", async () => {
    const { layer, mock } = await offlineLayer();
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    const released = await layer.tasks.releaseTask(created.task.id);
    if (!released.ok) throw new Error("releaseTask refused an owned task");
    expect(released.task.status).toBe("new");
    expect(released.task.ownerId).toBeUndefined();
    const records = await layer.offline.listRecords();
    expect(records.map((record) => record.kind)).toEqual([
      "create-task",
      "lifecycle-event",
      "lifecycle-event",
    ]);
    const releasedPayload = lifecyclePayload(records[2]);
    expect(releasedPayload.event.type).toBe("released");
    expect(releasedPayload.taskAfter.status).toBe("new");
    expect(releasedPayload.taskAfter.ownerId).toBeUndefined();
    expect(records.every((record) => record.state === "pending")).toBe(true);
    expect(mock.from).not.toHaveBeenCalled();
    // The offline read model reflects the release.
    await expect(layer.tasks.listRecentTasks(10)).resolves.toMatchObject({
      ok: true,
      tasks: [expect.objectContaining({ status: "new", ownerId: undefined })],
    });
  });

  it("offline tag correction (PM): tagged event queued with the new team", async () => {
    const { layer, mock } = await offlineLayer();
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const tagged = await layer.tasks.updateTaskTags(created.task.id, {
      team: "gardening",
      specialtyTags: ["irrigation"],
    });
    if (!tagged.ok) throw new Error("updateTaskTags refused a PM");
    expect(tagged.task.team).toBe("gardening");
    expect(tagged.task.specialtyTags).toEqual(["irrigation"]);
    const records = await layer.offline.listRecords();
    const taggedPayload = lifecyclePayload(records[1]);
    expect(taggedPayload.event.type).toBe("tagged");
    expect(taggedPayload.event.payload.team).toBe("gardening");
    expect(taggedPayload.taskAfter.team).toBe("gardening");
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("offline complete-with-photo: bytes land in the blob store, the record carries size/mime metadata, no network", async () => {
    const shared = createInMemoryOfflineState();
    const offlineStore = createInMemoryOfflineStore(shared);
    const { layer, mock } = await offlineLayer({ offlineStore });
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const claimed = await layer.tasks.claimTask(created.task.id);
    if (!claimed.ok) throw new Error("claimTask refused a new task");
    const completed = await layer.tasks.completeTask(created.task.id, {
      note: "Hedge trimmed",
      photos: [
        { bytes: new Uint8Array([5, 6]), filename: "done.jpg", mime: "image/png" },
      ],
    });
    if (!completed.ok) throw new Error("completeTask refused an owned task");
    expect(completed.task.status).toBe("done");
    const records = await layer.offline.listRecords();
    const completedPayload = lifecyclePayload(records[2]);
    expect(completedPayload.event.type).toBe("completed");
    expect(completedPayload.taskAfter.status).toBe("done");
    // The payload's photoRefs point at durable blob refs, and the record's
    // blobRefs carry the size/mime metadata only.
    const blobRef = records[2].blobRefs?.[0];
    expect(blobRef).toEqual({
      ref: expect.any(String),
      filename: "done.jpg",
      mime: "image/png",
      size: 2,
    });
    expect(completedPayload.event.payload.photoRefs).toEqual([blobRef?.ref]);
    // The bytes are retrievable through the SAME injected store (metadata +
    // byte length only — never pixels).
    const blob = await offlineStore.getBlob(blobRef?.ref ?? "");
    expect(blob?.bytes.length).toBe(2);
    expect(blob?.mime).toBe("image/png");
    expect(mock.from).not.toHaveBeenCalled();
    expect(mock.upload).not.toHaveBeenCalled();
    // The offline event history serves all three local events.
    await expect(layer.tasks.listTaskEvents(created.task.id)).resolves.toEqual({
      ok: true,
      events: expect.arrayContaining([
        expect.objectContaining({ type: "created" }),
        expect.objectContaining({ type: "claimed" }),
        expect.objectContaining({ type: "completed" }),
      ]),
    });
  });

  it("photo-less offline capture: the record carries NO blobRefs key (boundary)", async () => {
    const { layer } = await offlineLayer();
    const created = await layer.tasks.createTask({ description: "Offline" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const records = await layer.offline.listRecords();
    expect(records).toHaveLength(1);
    expect("blobRefs" in records[0]).toBe(false);
  });

  it("offline refusals enqueue NOTHING: non-PM assign (unauthorized), double claim (invalid-input), over-long note (invalid-input)", async () => {
    const gardenerLayer = await offlineLayer({
      session: GARDENER_SESSION,
    });
    const created = await gardenerLayer.layer.tasks.createTask({
      description: "Offline",
    });
    if (!created.ok) throw new Error("createTask refused a valid task");
    // Non-PM assign offline: refused, nothing queued.
    await expect(
      gardenerLayer.layer.tasks.assignTask(created.task.id, "pm@groundwork.test"),
    ).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
    expect(await gardenerLayer.layer.offline.listRecords()).toHaveLength(1);
    // Claim then claim again: the second is illegal, nothing queued.
    await gardenerLayer.layer.tasks.claimTask(created.task.id);
    await expect(
      gardenerLayer.layer.tasks.claimTask(created.task.id),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    expect(await gardenerLayer.layer.offline.listRecords()).toHaveLength(2);
    // An over-long completion note: refused, nothing queued.
    await expect(
      gardenerLayer.layer.tasks.completeTask(created.task.id, {
        note: "x".repeat(TASK_DESCRIPTION_MAX_LENGTH + 1),
      }),
    ).resolves.toMatchObject({ ok: false, reason: "invalid-input" });
    expect(await gardenerLayer.layer.offline.listRecords()).toHaveLength(2);
    expect(
      (await gardenerLayer.layer.offline.listRecords()).every(
        (record) => record.state === "pending",
      ),
    ).toBe(true);
    // Note-less AND photo-less completion is VALID at the seam (the online
    // path's validateCompleteTask allows it too; the note-or-photo rule is
    // the capture UI's concern, F-021/D2) — the offline path must match.
    const completed = await gardenerLayer.layer.tasks.completeTask(
      created.task.id,
      {},
    );
    if (!completed.ok) throw new Error("offline complete refused empty input");
    expect(await gardenerLayer.layer.offline.listRecords()).toHaveLength(3);
  });
});

describe("outbox queue boundaries (F-033 tester guards)", () => {
  it("markFailed on a SYNCED record moves it back to failed with attempts+1 (pinning current queue semantics)", async () => {
    const queue = createOutboxQueue(createInMemoryOfflineStore());
    const record = await queue.enqueue({
      kind: "create-task",
      payload: {
        task: {
          id: "task-1",
          villageKey: "default",
          description: "x",
          photoRefs: [],
          location: { source: "none" },
          status: "new",
          createdBy: "gardener@groundwork.test",
          createdAt: "2026-12-02T09:00:00.000Z",
        },
        createdEvent: {
          id: "event-1",
          taskId: "task-1",
          type: "created",
          actorId: "gardener@groundwork.test",
          at: "2026-12-02T09:00:00.000Z",
          payload: { description: "x" },
        },
      },
    });
    await queue.markSynced(record.id);
    const failed = await queue.markFailed(record.id, "late conflict");
    expect(failed).toMatchObject({
      state: "failed",
      attempts: 1,
      lastError: "late conflict",
    });
  });
});

describe("stub reload ordering (F-033 tester probe pin)", () => {
  /**
   * Documents the mixed seq spaces after a stub reload: loaded tasks carry
   * the STORE's seq, newly captured tasks carry the id-continuation
   * counter. With DISTINCT createdAt values ordering is correct; the tie
   * corner is covered in the F-033 test report (minor finding) and fixed +
   * regression-pinned below (builder rework, 2026-12-02: new tasks continue
   * from max(store seq, id seq)).
   */
  it("recent list after reload keeps newest-first ordering by createdAt", async () => {
    const shared = createInMemoryOfflineState();
    const first = createStubData({
      offlineStore: createInMemoryOfflineStore(shared),
    });
    const signedIn = await first.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("stub sign-in refused a fixture user");
    const created = await first.tasks.createTask({ description: "First" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    const reloaded = createStubData({
      offlineStore: createInMemoryOfflineStore(shared),
    });
    const reloadedIn = await reloaded.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!reloadedIn.ok) throw new Error("stub sign-in refused a fixture user");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await reloaded.tasks.createTask({ description: "Second" });
    if (!second.ok) throw new Error("createTask refused a valid task");
    const recent = await reloaded.tasks.listRecentTasks(10);
    if (!recent.ok) throw new Error("listRecentTasks refused");
    expect(recent.tasks.map((task) => task.id)).toEqual([
      second.task.id,
      created.task.id,
    ]);
  });

  /**
   * The tester's tie corner, now fixed and REGRESSION-pinned (builder
   * rework, 2026-12-02). Two photo-captures before the reload interleave
   * event/outbox/blob puts through the in-memory store's SHARED seq
   * counter, so the loaded tasks' store seqs (1 and 3) outrun the id
   * counter (2). With a constant now (the seam supports tied createdAt for
   * deterministic tests) the pre-fix stub pushed the third capture at seq
   * 3 — colliding with task-0002's store seq 3, and the newest capture was
   * not first. The fix continues new tasks from max(store seq, id seq), so
   * the third capture pushes ABOVE every loaded record.
   */
  it("recent list after reload keeps newest-first ordering on TIED createdAt (probe corner)", async () => {
    const shared = createInMemoryOfflineState();
    const now = () => "2026-12-02T09:00:00.000Z";
    const first = createStubData({
      offlineStore: createInMemoryOfflineStore(shared),
      now,
    });
    const signedIn = await first.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("stub sign-in refused a fixture user");
    for (const description of ["First", "Second"]) {
      const created = await first.tasks.createTask({
        description,
        photos: [
          {
            bytes: new Uint8Array([1]),
            filename: "a.jpg",
            mime: "image/jpeg",
          },
        ],
      });
      if (!created.ok) throw new Error("createTask refused a valid capture");
    }
    const reloaded = createStubData({
      offlineStore: createInMemoryOfflineStore(shared),
      now,
    });
    const reloadedIn = await reloaded.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!reloadedIn.ok) throw new Error("stub sign-in refused a fixture user");
    const third = await reloaded.tasks.createTask({ description: "Third" });
    if (!third.ok) throw new Error("createTask refused a valid capture");
    const recent = await reloaded.tasks.listRecentTasks(10);
    if (!recent.ok) throw new Error("listRecentTasks refused");
    expect(recent.tasks.map((task) => task.description)).toEqual([
      "Third",
      "Second",
      "First",
    ]);
  });

  /**
   * gv-tester (re-test, 2026-12-02): the max(store seq, id seq)
   * continuation deliberately mints id GAPS after a reload — in the probe
   * corner the loaded tasks' store seqs (1 and 3) push the id counter to 3,
   * so the reloaded capture mints task-0004 (task-0003 is skipped). The
   * load-bearing invariant is collision-freedom: the new id must be strictly
   * above every loaded id (gaps are cosmetic — ids are opaque client-minted
   * strings; the E2E stub is per-instance fresh and never sees gaps).
   */
  it("reloaded capture mints an id strictly above every loaded record (gap tolerated, no collision)", async () => {
    const shared = createInMemoryOfflineState();
    const first = createStubData({
      offlineStore: createInMemoryOfflineStore(shared),
    });
    const signedIn = await first.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("stub sign-in refused a fixture user");
    for (const description of ["First", "Second"]) {
      const created = await first.tasks.createTask({
        description,
        photos: [
          { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
        ],
      });
      if (!created.ok) throw new Error("createTask refused a valid capture");
    }
    const loadedIds = (await createInMemoryOfflineStore(shared).listTasks()).map(
      (record) => record.task.id,
    );
    const reloadedStub = createStubData({
      offlineStore: createInMemoryOfflineStore(shared),
    });
    const reloadedIn = await reloadedStub.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!reloadedIn.ok) throw new Error("stub sign-in refused a fixture user");
    const third = await reloadedStub.tasks.createTask({ description: "Third" });
    if (!third.ok) throw new Error("createTask refused a valid capture");
    expect(loadedIds).toEqual(["task-0001", "task-0002"]);
    // task-0002's STORE seq is 4 (outbox puts interleave without blobs, which
    // consume no seq), so the counter seeds to 4 and the capture mints
    // task-0005 — task-0003/task-0004 are skipped. Gaps are cosmetic.
    expect(third.task.id).toBe("task-0005");
    // ...and the minted id can never collide with a loaded one by design.
    expect(loadedIds).not.toContain(third.task.id);
  });
});
