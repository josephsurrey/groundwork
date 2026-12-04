import { beforeEach, describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

// Task lifecycle suites (F-021 transitions, gv-tester adversarial checks,
// F-025 identity normalization, F-048 zone assignment), split from
// data/stub.test.ts along the task seam (F-059, PROP-39); suites moved
// verbatim (storage injected, node env).
describe("stub task lifecycle (F-021)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  /**
   * Layer with a deterministic clock (one second per call) and a signed-in
   * user; roles sign in per test via signInAs.
   */
  async function layerWithClock() {
    let tick = 0;
    const layer = createStubData({
      storage,
      now: () => `2026-12-01T09:${String(tick++).padStart(2, "0")}:00.000Z`,
    });
    return layer;
  }

  async function signInAs(
    layer: Awaited<ReturnType<typeof layerWithClock>>,
    email: string,
  ) {
    const signedIn = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedIn.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  /** A captured task id, captured by the signed-in caller. */
  async function capturedTaskId(
    layer: Awaited<ReturnType<typeof layerWithClock>>,
  ) {
    const created = await layer.tasks.createTask({ description: "Trim the hedge by villa 4" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    return created.task.id;
  }

  const GARDENER = "gardener@groundwork.test";
  const LAWN = "lawn@groundwork.test";
  const PM = "pm@groundwork.test";

  it("records a created event on capture with actor and timestamp", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events).toHaveLength(1);
    expect(listed.events[0]).toMatchObject({
      taskId: id,
      type: "created",
      actorId: GARDENER,
      at: "2026-12-01T09:01:00.000Z",
      payload: { description: "Trim the hedge by villa 4" },
    });
  });

  it("claims a new task by any signed-in staff member, appending a claimed event", async () => {
    const layer = await signInAs(await layerWithClock(), LAWN);
    const id = await capturedTaskId(layer);
    const claimed = await layer.tasks.claimTask(id);
    expect(claimed).toMatchObject({
      ok: true,
      task: { id, status: "assigned", ownerId: LAWN },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "claimed",
    ]);
    expect(listed.events[1]).toMatchObject({
      actorId: LAWN,
      payload: { ownerId: LAWN },
    });
    expect(listed.events[1].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("refuses to claim an owned task or a done task, appending nothing", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    await expect(layer.tasks.claimTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "This task is already claimed or assigned",
    });
    await layer.auth.signOut();
    await signInAs(layer, PM);
    await layer.tasks.completeTask(id);
    await expect(layer.tasks.claimTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "A done task cannot be claimed",
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "claimed",
      "completed",
    ]);
  });

  it("refuses signed-out claimers before touching the task", async () => {
    const source = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(source);
    // A fresh instance with fresh storage: nobody is signed in.
    const signedOutLayer = createStubData({ storage: fakeStorage() });
    await expect(signedOutLayer.tasks.claimTask(id)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to claim tasks",
    });
  });

  it("assigns by the PM from new and re-assigns an owned task, appending assigned events", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await capturedTaskId(layer);
    const first = await layer.tasks.assignTask(id, GARDENER);
    expect(first).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: GARDENER },
    });
    const second = await layer.tasks.assignTask(id, LAWN);
    expect(second).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: LAWN },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "assigned",
      "assigned",
    ]);
    expect(listed.events[2].payload.ownerId).toBe(LAWN);
  });

  it("refuses assignment by non-PM roles — including the task's owner — before any change", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    for (const caller of [GARDENER, LAWN]) {
      await layer.auth.signOut();
      await signInAs(layer, caller);
      await expect(layer.tasks.assignTask(id, LAWN)).resolves.toMatchObject({
        ok: false,
        reason: "unauthorized",
        message: "Only the property manager can assign tasks",
      });
    }
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual(["created"]);
  });

  it("refuses an assignee-less or done-task assignment", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await capturedTaskId(layer);
    await expect(layer.tasks.assignTask(id, "   ")).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Choose a staff member to assign",
    });
    await layer.tasks.assignTask(id, GARDENER);
    await layer.tasks.completeTask(id);
    await expect(layer.tasks.assignTask(id, LAWN)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "A done task cannot be assigned",
    });
  });

  it("releases by the owner back to new, clearing the owner and recording the release", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    const released = await layer.tasks.releaseTask(id);
    expect(released).toMatchObject({
      ok: true,
      task: { status: "new", ownerId: undefined },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "claimed",
      "released",
    ]);
    expect(listed.events[2]).toMatchObject({
      actorId: GARDENER,
      payload: { previousOwnerId: GARDENER },
    });
  });

  it("releases by the PM when they are not the owner; other staff are refused", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    await expect(layer.tasks.releaseTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
      message:
        "Only the task's owner or the property manager can release it",
    });
    await layer.auth.signOut();
    await signInAs(layer, PM);
    await expect(layer.tasks.releaseTask(id)).resolves.toMatchObject({
      ok: true,
      task: { status: "new" },
    });
  });

  it("refuses releasing a task that is not owned", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await capturedTaskId(layer);
    await expect(layer.tasks.releaseTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Only a claimed or assigned task can be released",
    });
    await expect(layer.tasks.releaseTask("task-9999")).resolves.toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("completes by the owner from assigned with optional note and photos, recording the actor (§7.5)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    const done = await layer.tasks.completeTask(id, {
      note: "Hedge trimmed, clippings composted",
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "after.jpg", mime: "image/jpeg" },
      ],
    });
    expect(done).toMatchObject({ ok: true, task: { id, status: "done" } });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    const completed = listed.events[listed.events.length - 1];
    expect(completed).toMatchObject({
      type: "completed",
      actorId: GARDENER,
      payload: {
        note: "Hedge trimmed, clippings composted",
        photoRefs: [`data:image/jpeg;base64,${btoa("\u0001\u0002\u0003")}`],
      },
    });
  });

  it("completes photo-less (photo encouraged, not blocking §7.5) and by the PM when not the owner", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    await layer.auth.signOut();
    await signInAs(layer, PM);
    await expect(
      layer.tasks.completeTask(id, { note: "   " }),
    ).resolves.toMatchObject({ ok: true, task: { status: "done" } });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    const completed = listed.events[listed.events.length - 1];
    expect(completed.payload.photoRefs).toEqual([]);
    expect(completed.payload.note).toBeUndefined();
  });

  it("refuses completion by other staff, on a new task, and on a done task", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await expect(layer.tasks.completeTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Claim or assign the task before completing it",
    });
    await layer.tasks.claimTask(id);
    await layer.auth.signOut();
    await signInAs(layer, LAWN);
    await expect(layer.tasks.completeTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
      message:
        "Only the task's owner or the property manager can mark it done",
    });
    await layer.auth.signOut();
    await signInAs(layer, GARDENER);
    await layer.tasks.completeTask(id);
    await expect(layer.tasks.completeTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "This task is already done",
    });
  });

  it("applies the capture photo rules to completion photos (reuse, §7.5)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    await expect(
      layer.tasks.completeTask(id, {
        photos: [
          { bytes: new Uint8Array([1]), filename: "a.gif", mime: "image/gif" },
        ],
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Photos must be JPEG, PNG, or WebP",
    });
    await expect(
      layer.tasks.completeTask(id, {
        photos: [
          { bytes: new Uint8Array([1]), filename: "a.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([2]), filename: "b.jpg", mime: "image/jpeg" },
          { bytes: new Uint8Array([3]), filename: "c.jpg", mime: "image/jpeg" },
        ],
      }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Attach at most 2 photos",
    });
    // A photo-less completion after the refusals still works, and no
    // refusal leaked a completed event.
    await expect(layer.tasks.completeTask(id)).resolves.toMatchObject({
      ok: true,
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.filter((event) => event.type === "completed")).toHaveLength(1);
  });

  it("refuses a completion note beyond 2000 characters", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    await expect(
      layer.tasks.completeTask(id, { note: "x".repeat(2001) }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Keep the note within 2000 characters",
    });
  });

  it("updates tags by the PM at any stage, appending a tagged event with the new state", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await capturedTaskId(layer);
    const tagged = await layer.tasks.updateTaskTags(id, {
      team: "gardening",
      specialtyTags: ["irrigation", "roses "],
    });
    expect(tagged).toMatchObject({
      ok: true,
      task: { team: "gardening", specialtyTags: ["irrigation", "roses"] },
    });
    await layer.tasks.claimTask(id);
    // §7.17 correct-forward: tag corrections stay legal on owned/done tasks.
    const cleared = await layer.tasks.updateTaskTags(id, {
      team: null,
      specialtyTags: [],
    });
    expect(cleared).toMatchObject({
      ok: true,
      task: { team: undefined, specialtyTags: undefined },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "tagged",
      "claimed",
      "tagged",
    ]);
    expect(listed.events[1].payload).toEqual({
      team: "gardening",
      specialtyTags: ["irrigation", "roses"],
    });
    expect(listed.events[3].payload).toEqual({ team: null, specialtyTags: [] });
  });

  it("refuses tag updates by non-PM roles and invalid tag input", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await expect(
      layer.tasks.updateTaskTags(id, { team: "lawn" }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can change task tags",
    });
    await layer.auth.signOut();
    await signInAs(layer, PM);
    for (const badUpdate of [
      {},
      { team: "plumbing" as never },
      { specialtyTags: "irrigation" as never },
      { specialtyTags: ["   "] },
      { specialtyTags: Array.from({ length: 11 }, (_, i) => `tag-${i}`) },
      { specialtyTags: ["x".repeat(51)] },
    ]) {
      await expect(layer.tasks.updateTaskTags(id, badUpdate)).resolves.toMatchObject(
        { ok: false, reason: "invalid-input" },
      );
    }
  });

  it("lists queues oldest-unfinished-first with done excluded by default (D4)", async () => {
    let tick = 0;
    const layer = createStubData({
      storage,
      now: () => `2026-12-01T09:0${tick++}:00.000Z`,
    });
    await signInAs(layer, PM);
    const first = await capturedTaskId(layer);
    const second = await capturedTaskId(layer);
    const third = await capturedTaskId(layer);
    await layer.tasks.claimTask(second);
    await layer.tasks.completeTask(second);
    const queues = await layer.tasks.listQueues();
    if (!queues.ok) throw new Error("listQueues refused a valid list");
    expect(queues.tasks.map((task) => task.id)).toEqual([first, third]);
    const withDone = await layer.tasks.listQueues({ includeDone: true });
    if (!withDone.ok) throw new Error("listQueues refused a valid list");
    expect(withDone.tasks.map((task) => task.id)).toEqual([
      first,
      second,
      third,
    ]);
  });

  it("filters queues by team, the untagged queue, and specialty tag (D4)", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const hedge = await capturedTaskId(layer);
    const mowing = await capturedTaskId(layer);
    const mystery = await capturedTaskId(layer);
    await layer.tasks.updateTaskTags(hedge, {
      team: "gardening",
      specialtyTags: ["roses"],
    });
    await layer.tasks.updateTaskTags(mowing, { team: "lawn" });
    const byTeam = await layer.tasks.listQueues({ team: "gardening" });
    if (!byTeam.ok) throw new Error("listQueues refused a valid list");
    expect(byTeam.tasks.map((task) => task.id)).toEqual([hedge]);
    const byLawn = await layer.tasks.listQueues({ team: "lawn" });
    if (!byLawn.ok) throw new Error("listQueues refused a valid list");
    expect(byLawn.tasks.map((task) => task.id)).toEqual([mowing]);
    const untagged = await layer.tasks.listQueues({ team: "untagged" });
    if (!untagged.ok) throw new Error("listQueues refused a valid list");
    expect(untagged.tasks.map((task) => task.id)).toEqual([mystery]);
    const bySpecialty = await layer.tasks.listQueues({
      specialtyTag: "roses",
    });
    if (!bySpecialty.ok) throw new Error("listQueues refused a valid list");
    expect(bySpecialty.tasks.map((task) => task.id)).toEqual([hedge]);
    const noSpecialtyMatch = await layer.tasks.listQueues({
      specialtyTag: "irrigation",
    });
    if (!noSpecialtyMatch.ok) throw new Error("listQueues refused a valid list");
    expect(noSpecialtyMatch.tasks).toEqual([]);
  });

  it("refuses queue and history reads when signed out, with not-found for unknown ids", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    await layer.auth.signOut();
    await expect(layer.tasks.listQueues()).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see the queues",
    });
    await expect(layer.tasks.listTaskEvents(id)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Sign in to see task history",
    });
    await signInAs(layer, GARDENER);
    await expect(layer.tasks.listTaskEvents("task-9999")).resolves.toMatchObject(
      { ok: false, reason: "not-found" },
    );
    // claim/release/complete resolve the task before anything else, so an
    // unknown id refuses with not-found…
    await expect(layer.tasks.claimTask("task-9999")).resolves.toMatchObject({
      ok: false,
      reason: "not-found",
    });
    await expect(layer.tasks.releaseTask("task-9999")).resolves.toMatchObject({
      ok: false,
      reason: "not-found",
    });
    await expect(layer.tasks.completeTask("task-9999")).resolves.toMatchObject({
      ok: false,
      reason: "not-found",
    });
    // …but assign/updateTaskTags are PM-only and check the role first
    // (unauthorized wins before any task lookup, F-003 NOT_MANAGER order).
    await expect(layer.tasks.assignTask("task-9999", GARDENER)).resolves.toMatchObject(
      { ok: false, reason: "unauthorized" },
    );
    await expect(
      layer.tasks.updateTaskTags("task-9999", { team: "lawn" }),
    ).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
  });

  it("keeps the event history append-only and read-only: returned events are copies (§7.17)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    listed.events[0].payload.description = "mutated";
    listed.events.push({
      id: "event-fake",
      taskId: id,
      type: "completed",
      actorId: GARDENER,
      at: "2026-12-01T23:59:00.000Z",
      payload: {},
    });
    const again = await layer.tasks.listTaskEvents(id);
    if (!again.ok) throw new Error("listTaskEvents refused a valid task");
    expect(again.events).toHaveLength(1);
    expect(again.events[0].payload.description).toBe(
      "Trim the hedge by villa 4",
    );
  });

  it("exposes exactly the F-021 seam surface with no delete anywhere (§7.17)", async () => {
    const layer = createStubData({ storage });
    expect(Object.keys(layer.tasks).sort()).toEqual([
      "assignTask",
      "claimTask",
      "completeTask",
      "createTask",
      "listQueues",
      "listRecentTasks",
      "listTaskEvents",
      "releaseTask",
      "updateTaskTags",
      "updateTaskZone",
    ]);
    for (const method of Object.keys(layer.tasks)) {
      expect(method).not.toMatch(/delete|remove|destroy/i);
    }
  });
});

/**
 * Adversarial checks (F-021, gv-tester 2026-12-01): behaviors the main
 * lifecycle block left implicit — transition rules beating permissions for
 * the PM, the done-branch of release, tag-clearing semantics, photos-only
 * completion payloads, and the mixed-case assignee gap (pinned honestly, see
 * that test's name).
 */
describe("stub task lifecycle adversarial checks (F-021, gv-tester)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  const GARDENER = "gardener@groundwork.test";
  const PM = "pm@groundwork.test";

  async function signedIn(email: string) {
    const layer = createStubData({ storage });
    const signedInResult = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedInResult.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  async function capturedTaskId(
    layer: Awaited<ReturnType<typeof signedIn>>,
  ) {
    const created = await layer.tasks.createTask({ description: "Trim the hedge by villa 4" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    return created.task.id;
  }

  it("refuses completion of a new task even for the PM (transition rules precede permissions)", async () => {
    const layer = await signedIn(PM);
    const id = await capturedTaskId(layer);
    await expect(layer.tasks.completeTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Claim or assign the task before completing it",
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual(["created"]);
  });

  it("refuses releasing a done task (the done branch of the release refusal)", async () => {
    const layer = await signedIn(GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    const done = await layer.tasks.completeTask(id, { note: "finished" });
    if (!done.ok) throw new Error("completeTask refused a valid completion");
    await expect(layer.tasks.releaseTask(id)).resolves.toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Only a claimed or assigned task can be released",
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "claimed",
      "completed",
    ]);
  });

  it("clears the team with team: null alone and moves the task into the untagged queue (D3/D4)", async () => {
    const layer = await signedIn(PM);
    const id = await capturedTaskId(layer);
    const tagged = await layer.tasks.updateTaskTags(id, {
      team: "gardening",
      specialtyTags: ["roses"],
    });
    if (!tagged.ok) throw new Error("updateTaskTags refused a valid update");
    const cleared = await layer.tasks.updateTaskTags(id, { team: null });
    expect(cleared).toMatchObject({ ok: true, task: { team: undefined } });
    const untagged = await layer.tasks.listQueues({ team: "untagged" });
    if (!untagged.ok) throw new Error("listQueues refused a valid read");
    expect(untagged.tasks.map((task) => task.id)).toContain(id);
    const gardening = await layer.tasks.listQueues({ team: "gardening" });
    if (!gardening.ok) throw new Error("listQueues refused a valid read");
    expect(gardening.tasks.map((task) => task.id)).not.toContain(id);
    // The cleared task keeps its untouched specialty tags.
    expect(cleared.ok && cleared.task.specialtyTags).toEqual(["roses"]);
  });

  it("records a photos-only completion: exactly photoRefs in the payload, capture photos untouched on the task", async () => {
    const layer = await signedIn(GARDENER);
    const id = await capturedTaskId(layer);
    await layer.tasks.claimTask(id);
    const done = await layer.tasks.completeTask(id, {
      photos: [
        { bytes: new Uint8Array([1, 2, 3]), filename: "after.jpg", mime: "image/jpeg" },
      ],
    });
    expect(done).toMatchObject({ ok: true, task: { status: "done" } });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    const completed = listed.events.find((event) => event.type === "completed");
    expect(completed).toBeDefined();
    expect(Object.keys(completed?.payload ?? {})).toEqual(["photoRefs"]);
    expect(completed?.payload.photoRefs).toHaveLength(1);
    const queues = await layer.tasks.listQueues({ includeDone: true });
    if (!queues.ok) throw new Error("listQueues refused a valid read");
    const doneTask = queues.tasks.find((task) => task.id === id);
    expect(doneTask?.photoRefs).toHaveLength(0);
  });

  it("stores a mixed-case assignee as the canonical lowercase identity (F-025 mixed-assignee normalization)", async () => {
    const layer = await signedIn(PM);
    const id = await capturedTaskId(layer);
    // A mixed-case naming of a real staff member is stored as the canonical
    // lowercase account email (createAccount lowercases; seeds are lowercase),
    // so the assignee's own owner checks now pass.
    const assigned = await layer.tasks.assignTask(id, "Gardener@Groundwork.Test");
    expect(assigned).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: "gardener@groundwork.test" },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    const assignedEvent = listed.events.find((event) => event.type === "assigned");
    expect(assignedEvent).toMatchObject({
      actorId: "pm@groundwork.test",
      payload: { ownerId: "gardener@groundwork.test" },
    });
    await layer.auth.signOut();
    await layer.auth.signIn(GARDENER, STUB_FIXTURE_PASSWORD);
    await expect(layer.tasks.completeTask(id)).resolves.toMatchObject({
      ok: true,
      task: { status: "done" },
    });
  });

  it("records a claim issued from a mixed-case sign-in with the canonical identity (F-025)", async () => {
    // Sign-in matches case-insensitively and the session carries the
    // canonical stored account email; the claim write path stores that
    // canonical identity in the task owner and the event payload.
    const layer = await signedIn("Gardener@Groundwork.Test");
    const id = await capturedTaskId(layer);
    const claimed = await layer.tasks.claimTask(id);
    expect(claimed).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: "gardener@groundwork.test" },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    const claimedEvent = listed.events.find((event) => event.type === "claimed");
    expect(claimedEvent).toMatchObject({
      actorId: "gardener@groundwork.test",
      payload: { ownerId: "gardener@groundwork.test" },
    });
  });
});

/**
 * F-025 gv-tester adversarial additions: boundary shapes of the assignee
 * input around the new normalizeIdentity seam (trim + lowercase composed),
 * on top of the F-021 block's coverage of the blank-assignee refusal.
 */
describe("stub identity normalization adversarial checks (F-025, gv-tester)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  const GARDENER = "gardener@groundwork.test";
  const PM = "pm@groundwork.test";

  async function signedIn(email: string) {
    const layer = createStubData({ storage });
    const signedInResult = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedInResult.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  async function capturedTaskId(
    layer: Awaited<ReturnType<typeof signedIn>>,
  ) {
    const created = await layer.tasks.createTask({ description: "Trim the hedge by villa 4" });
    if (!created.ok) throw new Error("createTask refused a valid task");
    return created.task.id;
  }

  it("stores a whitespace-and-mixed-case assignee as the canonical identity (F-025 boundary)", async () => {
    // trim and lowercase must compose: the pre-F-025 code trimmed only, so
    // this exact input used to land with the mixed-case owner verbatim.
    const layer = await signedIn(PM);
    const id = await capturedTaskId(layer);
    const assigned = await layer.tasks.assignTask(
      id,
      "  Gardener@Groundwork.Test  ",
    );
    expect(assigned).toMatchObject({
      ok: true,
      task: { status: "assigned", ownerId: GARDENER },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    const assignedEvent = listed.events.find((event) => event.type === "assigned");
    expect(assignedEvent).toMatchObject({
      actorId: PM,
      payload: { ownerId: GARDENER },
    });
  });
});

describe("stub tasks - zone assignment (F-048)", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
  });

  async function layerWithClock() {
    let tick = 0;
    const layer = createStubData({
      storage,
      now: () => `2026-12-04T09:${String(tick++).padStart(2, "0")}:00.000Z`,
    });
    return layer;
  }

  async function signInAs(
    layer: Awaited<ReturnType<typeof layerWithClock>>,
    email: string,
  ) {
    const signedIn = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedIn.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  async function capturedTaskId(
    layer: Awaited<ReturnType<typeof layerWithClock>>,
    zoneId?: string,
  ) {
    const created = await layer.tasks.createTask(
      zoneId === undefined
        ? { description: "Trim the hedge by villa 4" }
        : { description: "Trim the hedge by villa 4", zoneId },
    );
    if (!created.ok) throw new Error("createTask refused a valid task");
    return created.task.id;
  }

  const PM = "pm@groundwork.test";
  const GARDENER = "gardener@groundwork.test";

  it("a capture may carry a zone reference; the created event records it", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer, "zone-alpha");
    const created = await layer.tasks.listRecentTasks(10);
    if (!created.ok) throw new Error("listRecentTasks refused a valid read");
    const task = created.tasks.find((t) => t.id === id);
    expect(task?.zoneId).toBe("zone-alpha");
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events[0]).toMatchObject({
      type: "created",
      payload: { description: "Trim the hedge by villa 4", zoneId: "zone-alpha" },
    });
  });

  it("a capture without a zone stays zone-less (M2 regression guard)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    const created = await layer.tasks.listRecentTasks(10);
    if (!created.ok) throw new Error("listRecentTasks refused a valid read");
    const task = created.tasks.find((t) => t.id === id);
    expect(task?.zoneId).toBeUndefined();
  });

  it("refuses a blank zone reference at capture", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const created = await layer.tasks.createTask({
      description: "Trim the hedge by villa 4",
      zoneId: "   ",
    });
    expect(created).toMatchObject({ ok: false, reason: "invalid-input" });
  });

  it("a non-PM cannot correct a task's zone (role gating)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer);
    const zoned = await layer.tasks.updateTaskZone(id, "zone-alpha");
    expect(zoned).toMatchObject({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can change a task's zone",
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual(["created"]);
  });

  it("the PM corrects the zone; the zoned event appends (history untouched)", async () => {
    const layer = await signInAs(await layerWithClock(), GARDENER);
    const id = await capturedTaskId(layer, "zone-alpha");
    // Same layer instance (stub tasks are in-memory per instance): the PM
    // signs in over the gardener's session. The created event's actor
    // stays the gardener; the zoned event's actor is the PM.
    const pmSignIn = await layer.auth.signIn(PM, STUB_FIXTURE_PASSWORD);
    if (!pmSignIn.ok) throw new Error("fixture PM sign-in failed");
    const zoned = await layer.tasks.updateTaskZone(id, "zone-beta");
    expect(zoned).toMatchObject({ ok: true, task: { zoneId: "zone-beta" } });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "zoned",
    ]);
    expect(listed.events[1]).toMatchObject({
      actorId: PM,
      payload: { zoneId: "zone-beta" },
    });
  });

  it("clearing the zone (null) records a zoned event with a null payload", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await capturedTaskId(layer, "zone-alpha");
    const cleared = await layer.tasks.updateTaskZone(id, null);
    expect(cleared).toMatchObject({
      ok: true,
      task: { zoneId: undefined },
    });
    const listed = await layer.tasks.listTaskEvents(id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events[1]).toMatchObject({
      type: "zoned",
      payload: { zoneId: null },
    });
  });

  it("correct-forward: a done task may still be re-zoned (7.17)", async () => {
    const layer = await signInAs(await layerWithClock(), PM);
    const id = await capturedTaskId(layer);
    const claimed = await layer.tasks.claimTask(id);
    if (!claimed.ok) throw new Error("claimTask refused a valid claim");
    const done = await layer.tasks.completeTask(id, { note: "done" });
    if (!done.ok) throw new Error("completeTask refused a valid completion");
    const zoned = await layer.tasks.updateTaskZone(id, "zone-beta");
    expect(zoned).toMatchObject({ ok: true, task: { status: "done", zoneId: "zone-beta" } });
  });
});
