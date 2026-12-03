// @vitest-environment jsdom
// Task detail tests (F-023): the full record, the history/evidence list with
// actor + timestamp + payload summaries, the completion form (F-009 pattern:
// optional photo + optional note), and the action gating. These run against
// the REAL stub provider (createStubData) like the board tests — no
// re-implemented lifecycle logic here.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import TaskDetailScreen from "./TaskDetailScreen";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import { TASK_PHOTO_MAX_COUNT } from "./data/task-validation";
import type { PhotoCodec, PhotoSize } from "./photo";
import type { GroundworkSession } from "./data/types";

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
});

type Stub = ReturnType<typeof createStubData>;

/** Signs the stub in as a fixture user and returns that session. */
async function makeSession(
  stub: Stub,
  email: string,
): Promise<GroundworkSession> {
  const result = await stub.auth.signIn(email, STUB_FIXTURE_PASSWORD);
  if (!result.ok) throw new Error(`stub sign-in failed for ${email}`);
  return result.session;
}

/**
 * Deterministic codec double (F-009): no pixels involved anywhere.
 */
function fakeCodec(): PhotoCodec {
  return {
    decodeSize: vi.fn(async () => ({ width: 800, height: 600 }) as PhotoSize),
    encodeJpeg: vi.fn(async () => new Uint8Array(64)),
  };
}

/** A small fixture file; the codec never reads its bytes. */
function photoFile(name = "done.png", mime = "image/png"): File {
  return new File([new Uint8Array(512)], name, { type: mime });
}

/** Seeds a task, claims it, and returns its id. Signed-in user must claim. */
async function seedClaimedTask(stub: Stub, description: string): Promise<string> {
  const created = await stub.tasks.createTask({ description });
  if (!created.ok) throw new Error(`stub task creation failed: ${created.message}`);
  const claimed = await stub.tasks.claimTask(created.task.id);
  if (!claimed.ok) throw new Error(`stub claim failed: ${claimed.message}`);
  return created.task.id;
}

async function openDetail(
  stub: Stub,
  session: GroundworkSession,
  taskId: string,
) {
  render(
    <TaskDetailScreen
      session={session}
      taskId={taskId}
      tasks={stub.tasks}
      accounts={stub.accounts}
      photoCodec={fakeCodec()}
    />,
  );
  await screen.findByTestId("task-detail-description");
}

describe("task detail screen (F-023)", () => {
  it("renders the full record: description, status, owner, created-by/at, location", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Rake the gravel path",
      location: { source: "manual", note: "Villa 3 shed" },
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetail(stub, session, created.task.id);

    expect(screen.getByTestId("task-detail-description").textContent).toBe(
      "Rake the gravel path",
    );
    expect(screen.getByTestId("task-detail-status").textContent).toBe("new");
    expect(screen.queryByTestId("task-detail-owner")).toBeNull();
    // §7.4: created-by/at — actor name (self, from the session) + timestamp.
    expect(screen.getByTestId("task-detail-created").textContent).toContain(
      "Captured by Gina Gardener on ",
    );
    // F-010 readout pattern: note + coordinates as text.
    expect(screen.getByTestId("task-detail-location").textContent).toBe(
      "Location: Villa 3 shed",
    );
  });

  it("detail renders unit + Lumin reference, and the requester name only when set", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Rose bed pruning",
      resident: { unit: "12", luminRef: "LUM-4471", requesterName: "Ida Bloom" },
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetail(stub, session, created.task.id);

    expect(screen.getByTestId("task-detail-unit").textContent).toBe("Unit 12");
    expect(screen.getByTestId("task-detail-lumin-ref").textContent).toBe(
      "Lumin reference: LUM-4471",
    );
    expect(screen.getByTestId("task-detail-requester").textContent).toBe(
      "Requested by Ida Bloom",
    );

    // Without a requester name there is no requester line (minimal PII, §10.1).
    cleanup();
    const plain = await stub.tasks.createTask({
      description: "Second look at the same bed",
      resident: { unit: "12", luminRef: "LUM-4471" },
    });
    if (!plain.ok) throw new Error("stub task creation failed");
    await openDetail(stub, session, plain.task.id);
    expect(screen.getByTestId("task-detail-unit").textContent).toBe("Unit 12");
    expect(screen.queryByTestId("task-detail-requester")).toBeNull();
  });

  it("renders capture photo refs as img elements with alt text (never pixels)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Broken gate hinge",
      photos: [
        { bytes: new Uint8Array(8), filename: "gate.jpg", mime: "image/jpeg" },
      ],
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetail(stub, session, created.task.id);

    const images = screen.getAllByTestId("task-detail-photo");
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute("alt")).toBe("Photo 1 for this task");
    expect(images[0]?.getAttribute("src")).toContain("data:");
  });

  it("history renders all recorded transitions with actor + timestamp, oldest first", async () => {
    const stub = createStubData();
    // Gardener captures and claims; the PM view then resolves the actor
    // names through the accounts seam.
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Trim the hedge rows");
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    await openDetail(stub, pmSession, taskId);

    const events = screen.getAllByTestId("task-event");
    expect(events).toHaveLength(2);
    expect(events[0]?.querySelector('[data-testid="task-event-type"]')?.textContent).toBe(
      "created",
    );
    expect(events[0]?.querySelector('[data-testid="task-event-actor"]')?.textContent).toBe(
      "Gina Gardener",
    );
    expect(events[0]?.querySelector('[data-testid="task-event-at"]')?.textContent).toMatch(
      /\d{1,2} \w{3} \d{4}, \d{2}:\d{2}/,
    );
    expect(events[0]?.querySelector('[data-testid="task-event-summary"]')?.textContent).toBe(
      "Trim the hedge rows",
    );
    expect(events[1]?.querySelector('[data-testid="task-event-type"]')?.textContent).toBe(
      "claimed",
    );
    expect(events[1]?.querySelector('[data-testid="task-event-actor"]')?.textContent).toBe(
      "Gina Gardener",
    );
    expect(events[1]?.querySelector('[data-testid="task-event-summary"]')?.textContent).toBe(
      "Owner: Gina Gardener",
    );
  });

  it("actor names fall back to the identity id when the viewer cannot read accounts", async () => {
    const stub = createStubData();
    // PM captures; the gardener (not PM) sees the PM's email, not a name.
    await makeSession(stub, "pm@groundwork.test");
    const created = await stub.tasks.createTask({ description: "Sweep the path" });
    if (!created.ok) throw new Error("stub task creation failed");
    const session = await makeSession(stub, "lawn@groundwork.test");
    await openDetail(stub, session, created.task.id);

    const actors = screen
      .getAllByTestId("task-event-actor")
      .map((node) => node.textContent);
    expect(actors).toEqual(["pm@groundwork.test"]);
  });

  it("completion without a photo is allowed (§7.5/D2) and shows the note in the history", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Water the planters");
    const session = await makeSession(stub, "gardener@groundwork.test");
    await openDetail(stub, session, taskId);

    fireEvent.click(screen.getByTestId("task-detail-complete"));
    const form = await screen.findByTestId("task-detail-complete-form");
    fireEvent.change(
      form.querySelector('[data-testid="task-detail-complete-note"]')!,
      { target: { value: "All watered, nozzle replaced" } },
    );
    // Submit is enabled with no photo attached — a photo never blocks.
    const submit = screen.getByTestId(
      "task-detail-complete-submit",
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    await waitFor(() =>
      expect(screen.getByTestId("task-detail-status").textContent).toBe("done"),
    );
    const summaries = screen
      .getAllByTestId("task-event-summary")
      .map((node) => node.textContent ?? "");
    expect(summaries.some((text) => text.includes("All watered, nozzle replaced"))).toBe(
      true,
    );
    // The completion record is mandatory and displayed: who marked it done.
    const completed = screen
      .getAllByTestId("task-event")
      .find(
        (node) =>
          node.querySelector('[data-testid="task-event-type"]')?.textContent ===
          "completed",
      );
    expect(
      completed?.querySelector('[data-testid="task-event-actor"]')?.textContent,
    ).toBe("Gina Gardener");
    // No photo was attached: no completion photo renders anywhere.
    expect(screen.queryByTestId("task-event-photo")).toBeNull();
  });

  it("completion with a photo stores ref + note and renders them in the history", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Mulch the rose beds");
    const session = await makeSession(stub, "gardener@groundwork.test");
    await openDetail(stub, session, taskId);

    fireEvent.click(screen.getByTestId("task-detail-complete"));
    await screen.findByTestId("task-detail-complete-form");
    fireEvent.change(
      screen
        .getByTestId("task-detail-complete-form")
        .querySelector('[data-testid="task-detail-complete-note"]')!,
      { target: { value: "Two barrows of mulch spread" } },
    );
    fireEvent.change(
      screen.getByTestId("task-detail-complete-photo-input"),
      { target: { files: [photoFile()] } },
    );
    await waitFor(() =>
      expect(
        (screen.getByTestId("task-detail-complete-submit") as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByTestId("task-detail-complete-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("task-detail-status").textContent).toBe("done"),
    );
    const summaries = screen
      .getAllByTestId("task-event-summary")
      .map((node) => node.textContent ?? "");
    expect(
      summaries.some(
        (text) =>
          text.includes("Two barrows of mulch spread") &&
          text.includes("1 completion photo"),
      ),
    ).toBe(true);
    // The stored ref renders with alt text (DOM presence, never pixels).
    const photos = screen.getAllByTestId("task-event-photo");
    expect(photos.length).toBeGreaterThanOrEqual(1);
    expect(photos[0]?.getAttribute("alt")).toBe(
      "Completion photo 1 for this task",
    );
  });

  it("tag edit is refused for non-PM at the UI level (F-021 D3): no control renders", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Check the irrigation drippers");
    // A staff member who is neither owner nor PM: no tag edit, no assign,
    // no complete, no release — a row never shows a dead control (F-022
    // convention carried to the detail view).
    const session = await makeSession(stub, "lawn@groundwork.test");
    await openDetail(stub, session, taskId);

    expect(screen.queryByTestId("task-detail-tags-form")).toBeNull();
    expect(screen.queryByTestId("task-detail-tags-team")).toBeNull();
    expect(screen.queryByTestId("task-detail-tags-submit")).toBeNull();
    expect(screen.queryByTestId("task-detail-assign")).toBeNull();
    expect(screen.queryByTestId("task-detail-complete")).toBeNull();
    expect(screen.queryByTestId("task-detail-release")).toBeNull();
  });

  it("PM tag edit updates tags and the tagged event shows old → new immediately", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Aerate the bowling green");
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    await openDetail(stub, pmSession, taskId);

    fireEvent.change(screen.getByTestId("task-detail-tags-team"), {
      target: { value: "gardening" },
    });
    fireEvent.change(screen.getByTestId("task-detail-tags-specialty"), {
      target: { value: "irrigation" },
    });
    fireEvent.click(screen.getByTestId("task-detail-tags-submit"));

    // The history refetches through the seam: the tagged event is visible
    // immediately, with the change from the previous state (untagged/none).
    await waitFor(() => {
      const summaries = screen
        .getAllByTestId("task-event-summary")
        .map((node) => node.textContent ?? "");
      expect(
        summaries.some((text) => text.includes("Team: untagged → gardening")),
      ).toBe(true);
    });
    const summaries = screen
      .getAllByTestId("task-event-summary")
      .map((node) => node.textContent ?? "");
    expect(
      summaries.some((text) =>
        text.includes("Specialty: none → irrigation"),
      ),
    ).toBe(true);
    expect(screen.getByTestId("task-detail-tags-team")).toBeTruthy();
  });

  it("PM assignment from the detail picker lands in the history as Assigned to <name>", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({ description: "Rake leaves" });
    if (!created.ok) throw new Error("stub task creation failed");
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    await openDetail(stub, pmSession, created.task.id);

    fireEvent.change(screen.getByTestId("task-detail-assign-select"), {
      target: { value: "lawn@groundwork.test" },
    });
    fireEvent.click(screen.getByTestId("task-detail-assign-button"));

    await waitFor(() =>
      expect(screen.getByTestId("task-detail-status").textContent).toBe(
        "assigned",
      ),
    );
    const summaries = screen
      .getAllByTestId("task-event-summary")
      .map((node) => node.textContent ?? "");
    expect(summaries.some((text) => text.includes("Assigned to Lars Lawn"))).toBe(
      true,
    );
  });

  it("renders Complete/Release for the owner or PM only (same gating as the board)", async () => {
    const stub = createStubData();
    // Gardener captures; lawn user (neither owner nor PM) sees no actions.
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Frost-check the olive pots");
    const session = await makeSession(stub, "lawn@groundwork.test");
    await openDetail(stub, session, taskId);
    expect(screen.queryByTestId("task-detail-complete")).toBeNull();
    expect(screen.queryByTestId("task-detail-release")).toBeNull();

    // The owner sees both; the PM sees both plus the assign picker.
    cleanup();
    const ownerSession = await makeSession(stub, "gardener@groundwork.test");
    await openDetail(stub, ownerSession, taskId);
    expect(screen.getByTestId("task-detail-complete")).toBeDefined();
    expect(screen.getByTestId("task-detail-release")).toBeDefined();
    expect(screen.queryByTestId("task-detail-assign")).toBeNull();

    cleanup();
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    await openDetail(stub, pmSession, taskId);
    expect(screen.getByTestId("task-detail-complete")).toBeDefined();
    expect(screen.getByTestId("task-detail-release")).toBeDefined();
    expect(screen.getByTestId("task-detail-assign")).toBeDefined();
  });

  it("a done task offers no Complete/Release/Assign, but the PM can still correct tags (§7.17)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Replace the cracked pot");
    const done = await stub.tasks.completeTask(taskId, { note: "Fitted" });
    if (!done.ok) throw new Error(`stub complete failed: ${done.message}`);
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    await openDetail(stub, pmSession, taskId);

    expect(screen.getByTestId("task-detail-status").textContent).toBe("done");
    expect(screen.queryByTestId("task-detail-complete")).toBeNull();
    expect(screen.queryByTestId("task-detail-release")).toBeNull();
    expect(screen.queryByTestId("task-detail-assign")).toBeNull();
    expect(screen.getByTestId("task-detail-tags-form")).toBeDefined();
    // The full history survives: correct-forward keeps every prior event.
    expect(screen.getAllByTestId("task-event")).toHaveLength(3);
  });

  it("an unknown task id renders plain not-found text, not an error boundary", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <TaskDetailScreen
        session={session}
        taskId="task-9999"
        tasks={stub.tasks}
        accounts={stub.accounts}
        photoCodec={fakeCodec()}
      />,
    );
    await screen.findByTestId("task-detail-not-found");

    expect(screen.getByTestId("task-detail-not-found").textContent).toBe(
      "No task found for this id",
    );
    expect(screen.queryByTestId("task-detail-history")).toBeNull();
    expect(screen.queryByTestId("task-detail-description")).toBeNull();
  });

  it("refusals surface in the alert without losing the record", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Patch the hose");
    // The PM's detail view loads while the task is assigned; the owner then
    // releases it through the seam (a real second-device race), so the
    // PM's stale view still shows Complete.
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    await openDetail(stub, pmSession, taskId);
    const released = await stub.tasks.releaseTask(taskId);
    if (!released.ok) throw new Error("stub release failed");

    fireEvent.click(screen.getByTestId("task-detail-complete"));
    await screen.findByTestId("task-detail-complete-form");
    fireEvent.click(screen.getByTestId("task-detail-complete-submit"));
    await waitFor(() =>
      expect(
        screen.getByTestId("task-detail-action-error").textContent,
      ).toContain("Claim or assign the task before completing it"),
    );
    // The refusal appended no event: the view's history is unchanged (the
    // append-only record only moves forward on real transitions).
    expect(screen.getAllByTestId("task-event")).toHaveLength(2);
  });

  // --- gv-tester adversarial block (F-023) -------------------------------

  it("release from the detail returns the task to new and the released event names the previous owner (gv-tester)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Replant the herb spiral");
    const session = await makeSession(stub, "gardener@groundwork.test");
    await openDetail(stub, session, taskId);

    // Deliverable 4: every action's result is visible in the history
    // immediately — release was the one action without a behavior test.
    fireEvent.click(screen.getByTestId("task-detail-release"));
    await waitFor(() =>
      expect(screen.getByTestId("task-detail-status").textContent).toBe("new"),
    );
    const events = screen.getAllByTestId("task-event");
    expect(
      events.map(
        (node) =>
          node.querySelector('[data-testid="task-event-type"]')?.textContent,
      ),
    ).toEqual(["created", "claimed", "released"]);
    const released = events[2]!;
    expect(
      released.querySelector('[data-testid="task-event-actor"]')?.textContent,
    ).toBe("Gina Gardener");
    expect(
      released.querySelector('[data-testid="task-event-summary"]')
        ?.textContent,
    ).toBe("Previous owner: Gina Gardener");
    // Back to new: ownerless, so the Complete/Release controls and the
    // owner line all disappear; the PM assign picker would remain for a PM.
    expect(screen.queryByTestId("task-detail-complete")).toBeNull();
    expect(screen.queryByTestId("task-detail-release")).toBeNull();
    expect(screen.queryByTestId("task-detail-owner")).toBeNull();
  });

  it("the completion form caps photos at the F-009 limit and refuses extras without submitting (gv-tester)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    const taskId = await seedClaimedTask(stub, "Prune the espalier pears");
    const session = await makeSession(stub, "gardener@groundwork.test");
    await openDetail(stub, session, taskId);

    fireEvent.click(screen.getByTestId("task-detail-complete"));
    await screen.findByTestId("task-detail-complete-form");
    fireEvent.change(screen.getByTestId("task-detail-complete-photo-input"), {
      target: {
        files: [photoFile("a.png"), photoFile("b.png"), photoFile("c.png")],
      },
    });
    await waitFor(() =>
      expect(
        screen.getByTestId("task-detail-action-error").textContent,
      ).toBe(`Attach at most ${TASK_PHOTO_MAX_COUNT} photos`),
    );
    // Only the allowed number was attached; the extras were refused, not
    // silently dropped into the payload.
    expect(
      screen.getAllByTestId("task-detail-complete-photo-item"),
    ).toHaveLength(TASK_PHOTO_MAX_COUNT);
    expect(
      screen.getByTestId("task-detail-complete-photo-hint").textContent,
    ).toBe(`Attached ${TASK_PHOTO_MAX_COUNT} of ${TASK_PHOTO_MAX_COUNT}.`);
  });

  it("a seam failure on the history read renders the alert instead of the record (gv-tester)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Deadhead the dahlias",
    });
    if (!created.ok) throw new Error("stub task creation failed");
    // A non-not-found failure (backend unavailable): a plain error, no
    // crash, no record — the screen must not pretend to know the task.
    const failingTasks: typeof stub.tasks = {
      ...stub.tasks,
      listTaskEvents: async () => ({
        ok: false as const,
        reason: "unavailable" as const,
        message: "Backend unreachable",
      }),
    };
    render(
      <TaskDetailScreen
        session={session}
        taskId={created.task.id}
        tasks={failingTasks}
        accounts={stub.accounts}
        photoCodec={fakeCodec()}
      />,
    );
    await screen.findByTestId("task-detail-error");
    expect(screen.getByTestId("task-detail-error").textContent).toBe(
      "Backend unreachable",
    );
    expect(screen.queryByTestId("task-detail-not-found")).toBeNull();
    expect(screen.queryByTestId("task-detail-history")).toBeNull();
    expect(screen.queryByTestId("task-detail-description")).toBeNull();
  });
});

describe("task detail zone display + PM correction (F-048)", () => {
  const ZONE_POINTS = [
    { lat: -37.8136, lon: 144.9631 },
    { lat: -37.813, lon: 144.9631 },
    { lat: -37.813, lon: 144.964 },
  ];

  /** Seeds one active zone as the PM and returns its id. */
  async function seedZone(stub: Stub, name: string): Promise<string> {
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    void pmSession;
    const created = await stub.zones.createZone({
      kind: "zone",
      name,
      points: ZONE_POINTS,
    });
    if (!created.ok) throw new Error(`stub zone creation failed: ${created.message}`);
    return created.zone.id;
  }

  async function openDetailWithZones(
    stub: Stub,
    session: GroundworkSession,
    taskId: string,
  ) {
    render(
      <TaskDetailScreen
        session={session}
        taskId={taskId}
        tasks={stub.tasks}
        accounts={stub.accounts}
        zones={stub.zones}
        photoCodec={fakeCodec()}
      />,
    );
    await screen.findByTestId("task-detail-description");
  }

  it("detail shows the task's zone by name", async () => {
    const stub = createStubData();
    const zoneId = await seedZone(stub, "Alpha Park");
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Rake the gravel path",
      zoneId,
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetailWithZones(stub, session, created.task.id);
    expect(screen.getByTestId("task-detail-zone").textContent).toBe(
      "Zone: Alpha Park",
    );
  });

  it("a task's zone stays named after the zone is retired (getZone fallback, §7.17 — historical references stay valid)", async () => {
    const stub = createStubData();
    const zoneId = await seedZone(stub, "Alpha Park");
    // Retire while the PM session from seedZone is still the ambient one —
    // retireZone is PM-gated (F-045 AC 2).
    const retired = await stub.zones.retireZone(zoneId);
    if (!retired.ok) throw new Error("stub zone retire failed");
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Rake the gravel path",
      zoneId,
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetailWithZones(stub, session, created.task.id);
    expect(screen.getByTestId("task-detail-zone").textContent).toBe(
      "Zone: Alpha Park",
    );
  });

  it("the PM corrects the zone; history shows prior → corrected", async () => {
    const stub = createStubData();
    const zoneId = await seedZone(stub, "Alpha Park");
    const zoneId2 = await seedZone(stub, "Beta Green");
    const session = await makeSession(stub, "pm@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Rake the gravel path",
      zoneId,
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetailWithZones(stub, session, created.task.id);
    const form = screen.getByTestId("task-detail-zone-form");
    expect(form).toBeTruthy();
    const select = screen.getByTestId("task-detail-zone-select");
    fireEvent.change(select, { target: { value: zoneId2 } });
    fireEvent.submit(form);
    await waitFor(() => {
      expect(screen.getByTestId("task-detail-zone").textContent).toBe(
        "Zone: Beta Green",
      );
    });
    const listed = await stub.tasks.listTaskEvents(created.task.id);
    if (!listed.ok) throw new Error("listTaskEvents refused a valid task");
    expect(listed.events.map((event) => event.type)).toEqual([
      "created",
      "zoned",
    ]);
    // §7.17: the correction is visible in the history walk.
    expect(screen.getByTestId("task-detail-history").textContent).toContain(
      "Zone: Alpha Park → Beta Green",
    );
  });

  it("a non-PM gets no zone-correction form (role gating in the UI)", async () => {
    const stub = createStubData();
    const zoneId = await seedZone(stub, "Alpha Park");
    const session = await makeSession(stub, "gardener@groundwork.test");
    const created = await stub.tasks.createTask({
      description: "Rake the gravel path",
      zoneId,
    });
    if (!created.ok) throw new Error("stub task creation failed");
    await openDetailWithZones(stub, session, created.task.id);
    // The zone is still displayed; only the correction is PM-gated.
    expect(screen.getByTestId("task-detail-zone").textContent).toBe(
      "Zone: Alpha Park",
    );
    expect(screen.queryByTestId("task-detail-zone-form")).toBeNull();
  });
});
