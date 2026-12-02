import { describe, expect, it } from "vitest";
import type {
  GroundworkLifecycleEventOutboxPayload,
  GroundworkOutboxRecord,
  GroundworkTask,
  GroundworkTaskEvent,
  GroundworkTaskEventType,
  GroundworkTaskEventPayload,
} from "./types";
import {
  createInMemoryOfflineStore,
  createManualConnectivity,
  createOutboxQueue,
} from "./offline";
import { createSimulatedSyncBackend } from "./sim-backend";
import {
  SYNC_MAX_AUTO_ATTEMPTS,
  createSyncEngine,
  isPoisonedOutboxRecord,
  syncBackoffMs,
} from "./sync";
import type { SyncBackend, SyncReplayResult, SyncFocusTarget } from "./sync";

/**
 * F-035 tester additions (gv-tester): adversarial edges of the sync engine
 * the builder suites leave open — force vs. offline, the refused-capture
 * deferral (and that force does NOT override it), the createdAt tie-break,
 * the direct markRefused transition, the AUTO-retry poison path (the
 * builder's poison test burns the budget with forced passes), recovery from
 * a transient failure on a later auto attempt, and the poison-predicate
 * boundary. Blobs/photos are never involved here; assertions are on record
 * state and result tallies only (text-only working agreement).
 */

const GARDENER = "gardener@groundwork.test";

function testClock() {
  let nowMs = 1_700_000_000_000;
  return {
    now: () => new Date(nowMs).toISOString(),
    advanceMs: (ms: number) => {
      nowMs += ms;
    },
  };
}

function buildTask(overrides: Partial<GroundworkTask> = {}): GroundworkTask {
  return {
    id: "task-0001",
    villageKey: "default",
    description: "Trim the hedge by villa 4",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: GARDENER,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function buildEvent(
  overrides: {
    id?: string;
    type?: GroundworkTaskEventType;
    taskId?: string;
    payload?: GroundworkTaskEventPayload;
  } = {},
): GroundworkTaskEvent {
  return {
    id: overrides.id ?? "event-0001",
    taskId: overrides.taskId ?? "task-0001",
    type: overrides.type ?? "created",
    actorId: GARDENER,
    at: "2026-01-01T00:00:00.000Z",
    payload: overrides.payload ?? { description: "Trim the hedge by villa 4" },
  };
}

function scriptedBackend(script: Record<string, SyncReplayResult> = {}) {
  const replays: GroundworkOutboxRecord[] = [];
  const backend: SyncBackend = {
    async replay(record) {
      replays.push(structuredClone(record));
      return script[record.id] ?? { outcome: "applied" };
    },
  };
  return { backend, replays };
}

function fakeFocusTarget(): SyncFocusTarget {
  return {
    addEventListener() {},
    removeEventListener() {},
  };
}

describe("sync engine edges (F-035, gv-tester)", () => {
  it("force does not bypass a dead network: an offline flush stays skipped even with force", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const { backend, replays } = scriptedBackend();
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(false),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );

    await expect(engine.flush({ force: true })).resolves.toEqual({
      ran: false,
      skippedReason: "offline",
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect(replays).toHaveLength(0);
    expect((await outbox.list())[0]?.state).toBe("pending");
  });

  it("a refused capture defers its transition THIS pass; the next pass resolves it refused (correct-forward cascade)", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const task = buildTask();
    const capture = await outbox.enqueue({
      kind: "create-task",
      payload: { task, createdEvent: buildEvent() },
    });
    const transition = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-0002", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...task, status: "assigned", ownerId: GARDENER },
      } satisfies GroundworkLifecycleEventOutboxPayload,
    });
    // A server that refuses the capture but answers transitions with the
    // simulated backend's real semantics (the capture never landed there,
    // so the transition must come back not-found, refused — never applied).
    const sim = createSimulatedSyncBackend();
    const replays: GroundworkOutboxRecord[] = [];
    const backend: SyncBackend = {
      async replay(record, ctx) {
        replays.push(structuredClone(record));
        if (record.kind === "create-task") {
          return { outcome: "refused", message: "The server refused the task" };
        }
        return sim.replay(record, ctx);
      },
    };
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );

    // Pass 1: the capture's refusal defers the transition (no not-found
    // cascade within the pass that saw the capture fail).
    const first = await engine.flush();
    expect(first).toEqual({ ran: true, synced: 0, refused: 1, failed: 0, deferred: 1 });
    expect(replays.map((record) => record.id)).toEqual([capture.id]);
    expect((await store.getOutboxRecord(transition.id))?.state).toBe("pending");

    // Pass 2 (a later trigger): the transition replays and the server's
    // not-found refusal is RECORDED on it — resolved, visible, never
    // deleted and never silently retried forever.
    clock.advanceMs(60_000);
    const second = await engine.flush();
    expect(second).toEqual({ ran: true, synced: 0, refused: 1, failed: 0, deferred: 0 });
    expect(replays.map((record) => record.id)).toEqual([capture.id, transition.id]);
    const states = await outbox.list();
    expect(states.map((record) => [record.id === capture.id ? "capture" : "transition", record.state])).toEqual([
      ["capture", "refused"],
      ["transition", "refused"],
    ]);
    // The simulated server kept exactly nothing: the refused transition
    // never applied anywhere (§7.17 correct-forward).
    expect(sim.snapshot().tasks).toHaveLength(0);
    expect(sim.snapshot().events).toHaveLength(0);
  });

  it("breaks createdAt ties by enqueue order (seq), so capture still precedes its transition", async () => {
    const clock = testClock(); // frozen: both enqueues share one createdAt
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const task = buildTask();
    const first = await outbox.enqueue({
      kind: "create-task",
      payload: { task, createdEvent: buildEvent() },
    });
    const second = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-0002", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...task, status: "assigned", ownerId: GARDENER },
      } satisfies GroundworkLifecycleEventOutboxPayload,
    });
    expect(first.createdAt).toBe(second.createdAt);
    const { backend, replays } = scriptedBackend();
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );

    const result = await engine.flush();

    expect(result).toEqual({ ran: true, synced: 2, refused: 0, failed: 0, deferred: 0 });
    expect(replays.map((record) => record.id)).toEqual([first.id, second.id]);
  });

  it("markRefused resolves a pending record directly; a later flush never replays it", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const enqueued = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const refusedAt = clock.now();
    const refused = await outbox.markRefused(enqueued.id, "The server refused the task");
    expect(refused).toMatchObject({
      state: "refused",
      attempts: 1,
      lastError: "The server refused the task",
      lastAttemptAt: refusedAt,
    });

    const { backend, replays } = scriptedBackend();
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );
    clock.advanceMs(60_000);
    await expect(engine.flush({ force: true })).resolves.toEqual({
      ran: true,
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 0,
    });
    expect(replays).toHaveLength(0);
    expect((await store.getOutboxRecord(enqueued.id))?.state).toBe("refused");
  });

  it("keeps tasks independent in one pass: B's failed capture defers only B's transition (probe: cross-task interleave)", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const taskA = buildTask({ id: "task-a" });
    const taskB = buildTask({ id: "task-b", description: "Mow the lawn by villa 9" });
    const captureA = await outbox.enqueue({
      kind: "create-task",
      payload: { task: taskA, createdEvent: buildEvent({ id: "event-a1", taskId: "task-a" }) },
    });
    clock.advanceMs(5);
    const captureB = await outbox.enqueue({
      kind: "create-task",
      payload: {
        task: taskB,
        createdEvent: buildEvent({
          id: "event-b1",
          taskId: "task-b",
          payload: { description: "Mow the lawn by villa 9" },
        }),
      },
    });
    clock.advanceMs(5);
    const transitionA = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-a2", taskId: "task-a", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...taskA, status: "assigned", ownerId: GARDENER },
      } satisfies GroundworkLifecycleEventOutboxPayload,
    });
    clock.advanceMs(5);
    const transitionB = await outbox.enqueue({
      kind: "lifecycle-event",
      payload: {
        event: buildEvent({ id: "event-b2", taskId: "task-b", type: "claimed", payload: { ownerId: GARDENER } }),
        taskAfter: { ...taskB, status: "assigned", ownerId: GARDENER },
      } satisfies GroundworkLifecycleEventOutboxPayload,
    });
    const scripted = scriptedBackend({
      [captureB.id]: { outcome: "failed", message: "Network unreachable" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      scripted.backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );

    const result = await engine.flush();

    // Global createdAt order preserved; only B's downstream deferred.
    expect(scripted.replays.map((record) => record.id)).toEqual([
      captureA.id,
      captureB.id,
      transitionA.id,
    ]);
    expect(result).toEqual({ ran: true, synced: 2, refused: 0, failed: 1, deferred: 1 });
    expect((await store.getOutboxRecord(transitionA.id))?.state).toBe("synced");
    expect((await store.getOutboxRecord(transitionB.id))?.state).toBe("pending");
  });

  it("trigger lifecycle is idempotent: double start, double stop, restart", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    // A counting target: registration counts, so double-wiring shows up.
    let listeners = 0;
    const counting: SyncFocusTarget = {
      addEventListener() {
        listeners += 1;
      },
      removeEventListener() {
        listeners -= 1;
      },
    };
    const scripted = scriptedBackend();
    const engine = createSyncEngine(
      store,
      outbox,
      scripted.backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: counting },
    );

    engine.start();
    engine.start(); // second start must not double-wire
    expect(listeners).toBe(1);
    engine.stop();
    engine.stop(); // double stop must not throw or go negative
    expect(listeners).toBe(0);
    engine.start(); // a stopped engine can restart cleanly
    expect(listeners).toBe(1);
    engine.stop();
    expect(listeners).toBe(0);
  });

  it("parks a poisoned record through the AUTO-retry path (backoff waited each pass, no force)", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const enqueued = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    const scripted = scriptedBackend({
      [enqueued.id]: { outcome: "failed", message: "Server 500" },
    });
    const engine = createSyncEngine(
      store,
      outbox,
      scripted.backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );

    // Five auto passes, each waiting out the backoff that follows the last
    // failure — the field path (the trigger fires, the backoff gates it).
    let failures = 0;
    for (let attempt = 0; attempt < SYNC_MAX_AUTO_ATTEMPTS; attempt += 1) {
      const result = await engine.flush();
      failures += result.failed;
      clock.advanceMs(syncBackoffMs(attempt + 1) + 1);
    }
    expect(failures).toBe(SYNC_MAX_AUTO_ATTEMPTS);
    expect(scripted.replays).toHaveLength(SYNC_MAX_AUTO_ATTEMPTS);
    expect(await store.getOutboxRecord(enqueued.id)).toMatchObject({
      state: "failed",
      attempts: SYNC_MAX_AUTO_ATTEMPTS,
    });
    // Auto-retry has stopped: a later trigger defers the parked record.
    clock.advanceMs(syncBackoffMs(SYNC_MAX_AUTO_ATTEMPTS) + 1);
    await expect(engine.flush()).resolves.toEqual({
      ran: true,
      synced: 0,
      refused: 0,
      failed: 0,
      deferred: 1,
    });
    expect(scripted.replays).toHaveLength(SYNC_MAX_AUTO_ATTEMPTS);
  });

  it("a transient failure recovers on a later auto attempt and ends synced", async () => {
    const clock = testClock();
    const store = createInMemoryOfflineStore();
    const outbox = createOutboxQueue(store, { now: clock.now });
    const enqueued = await outbox.enqueue({
      kind: "create-task",
      payload: { task: buildTask(), createdEvent: buildEvent() },
    });
    let calls = 0;
    const backend: SyncBackend = {
      async replay() {
        calls += 1;
        if (calls === 1) return { outcome: "failed", message: "Network unreachable" };
        return { outcome: "applied" };
      },
    };
    const engine = createSyncEngine(
      store,
      outbox,
      backend,
      createManualConnectivity(true),
      { now: clock.now, focusTarget: fakeFocusTarget() },
    );

    const first = await engine.flush();
    expect(first).toEqual({ ran: true, synced: 0, refused: 0, failed: 1, deferred: 0 });
    clock.advanceMs(syncBackoffMs(1) + 1);
    const second = await engine.flush();
    expect(second).toEqual({ ran: true, synced: 1, refused: 0, failed: 0, deferred: 0 });
    expect((await store.getOutboxRecord(enqueued.id))?.state).toBe("synced");
    // Synced is terminal: further passes never replay it again.
    clock.advanceMs(60_000);
    await engine.flush();
    expect(calls).toBe(2);
  });
});

describe("poison predicate boundary (F-035, gv-tester)", () => {
  function recordWith(
    overrides: Partial<GroundworkOutboxRecord>,
  ): GroundworkOutboxRecord {
    return {
      id: "outbox-1",
      kind: "create-task",
      state: "failed",
      attempts: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      seq: 1,
      payload: { task: buildTask(), createdEvent: buildEvent() },
      ...overrides,
    };
  }

  it("poisons exactly at N consecutive failed attempts, and only while failed", () => {
    expect(isPoisonedOutboxRecord(recordWith({ attempts: SYNC_MAX_AUTO_ATTEMPTS - 1 }))).toBe(false);
    expect(isPoisonedOutboxRecord(recordWith({ attempts: SYNC_MAX_AUTO_ATTEMPTS }))).toBe(true);
    expect(isPoisonedOutboxRecord(recordWith({ attempts: SYNC_MAX_AUTO_ATTEMPTS + 10 }))).toBe(true);
    // A refused record is RESOLVED, never poisoned — whatever its attempts.
    expect(
      isPoisonedOutboxRecord(recordWith({ state: "refused", attempts: 99 })),
    ).toBe(false);
    // Pending/synced states are never poisoned.
    expect(isPoisonedOutboxRecord(recordWith({ state: "pending", attempts: 99 }))).toBe(false);
    expect(isPoisonedOutboxRecord(recordWith({ state: "synced", attempts: 99 }))).toBe(false);
  });
});
