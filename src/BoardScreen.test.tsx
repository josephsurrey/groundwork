// @vitest-environment jsdom
// Board screen tests (F-022): role gating, claim/complete flows, my-tasks
// filter, untagged queue presence, specialty filter. These run against the
// REAL stub provider (createStubData) so the board is exercised against the
// same queue semantics F-021 pinned — no re-implemented filter logic here.
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import BoardScreen from "./BoardScreen";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import type {
  GroundworkSession,
  GroundworkTasks,
  GroundworkUser,
} from "./data/types";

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
 * Seeds one task through the real seam. Tag updates are PM-only (F-021 D3),
 * so the stub must be signed in as the PM when tags are passed.
 */
async function seedTask(
  stub: Stub,
  description: string,
  tags?: { team?: "gardening" | "lawn" | null; specialtyTags?: string[] },
) {
  const created = await stub.tasks.createTask({ description });
  if (!created.ok) {
    throw new Error(`stub task creation failed: ${created.message}`);
  }
  if (tags !== undefined) {
    const tagged = await stub.tasks.updateTaskTags(created.task.id, tags);
    if (!tagged.ok) {
      throw new Error(`stub tag update failed: ${tagged.message}`);
    }
  }
  return created.task;
}

const STAFF: Array<[string, string]> = [
  ["pm@groundwork.test", "Pat Manager"],
  ["gardener@groundwork.test", "Gina Gardener"],
  ["lawn@groundwork.test", "Lars Lawn"],
];

describe("board screen (F-022)", () => {
  it("shows the Assign control to the PM only, then assigns through the seam (role gating)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    await seedTask(stub, "Fix the leaky irrigation line");

    // Gardener and lawn: no Assign anywhere; Claim is staff-wide.
    for (const [email] of STAFF.slice(1)) {
      const session = await makeSession(stub, email);
      render(
        <BoardScreen
          session={session}
          tasks={stub.tasks}
          accounts={stub.accounts}
        />,
      );
      await screen.findByTestId("board-task");
      expect(screen.queryByTestId("board-assign-select")).toBeNull();
      expect(screen.queryByTestId("board-assign-button")).toBeNull();
      expect(screen.getByTestId("board-claim")).toBeDefined();
      cleanup();
    }

    // PM: the assign picker draws from the accounts seam (enabled staff).
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    render(
      <BoardScreen
        session={pmSession}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    const select = (await screen.findByTestId(
      "board-assign-select",
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(1));
    const optionText = [...select.options].map((option) => option.textContent);
    for (const [, displayName] of STAFF) {
      expect(optionText.some((text) => text?.includes(displayName))).toBe(true);
    }

    // Assign flow: pick a staff member, confirm, row shows the owner.
    const row = screen.getByTestId("board-task");
    fireEvent.change(select, {
      target: { value: "gardener@groundwork.test" },
    });
    fireEvent.click(screen.getByTestId("board-assign-button"));
    await waitFor(() =>
      expect(row.textContent).toContain("gardener@groundwork.test"),
    );
    expect(screen.getByTestId("board-task-status").textContent).toBe(
      "assigned",
    );
  });

  it("renders Complete/Release for the owner or PM only (role gating)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    const created = await seedTask(stub, "Fix the gate hinge");
    const assigned = await stub.tasks.assignTask(
      created.id,
      "gardener@groundwork.test",
    );
    if (!assigned.ok) throw new Error(`stub assign failed: ${assigned.message}`);

    // The owner sees Complete and Release on their claimed task.
    let session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    expect(screen.getByTestId("board-complete")).toBeDefined();
    expect(screen.getByTestId("board-release")).toBeDefined();
    cleanup();

    // A non-owner colleague (not PM) sees neither — and cannot claim it
    // either, because it is no longer "new".
    session = await makeSession(stub, "lawn@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    expect(screen.queryByTestId("board-complete")).toBeNull();
    expect(screen.queryByTestId("board-release")).toBeNull();
    expect(screen.queryByTestId("board-claim")).toBeNull();
    expect(screen.queryByTestId("board-assign-select")).toBeNull();
  });

  it("claim → owner shown and the task leaves new (deliverable 8)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    await seedTask(stub, "Clear the drains by the greenhouse");
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    const row = await screen.findByTestId("board-task");
    expect(row.textContent).not.toContain("Owner:");
    fireEvent.click(screen.getByTestId("board-claim"));
    // Refetch lands: status assigned, owner shown, claim control gone.
    await waitFor(() =>
      expect(screen.getByTestId("board-task-status").textContent).toBe(
        "assigned",
      ),
    );
    expect(screen.getByTestId("board-task-owner").textContent).toContain(
      "gardener@groundwork.test",
    );
    expect(screen.queryByTestId("board-claim")).toBeNull();
    // The new owner now sees Complete + Release.
    expect(screen.getByTestId("board-complete")).toBeDefined();
    expect(screen.getByTestId("board-release")).toBeDefined();
  });

  it("complete → leaves the default queue; include done makes it reachable with status done (deliverable 8)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    await seedTask(stub, "Rake the leaves by the pond");
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    fireEvent.click(screen.getByTestId("board-claim"));
    await screen.findByTestId("board-complete");
    fireEvent.click(screen.getByTestId("board-complete"));
    // Default view excludes done (D4): the queue empties honestly.
    const empty = await screen.findByTestId("board-queue-untagged-empty");
    expect(empty.textContent).toBe("No open tasks");
    expect(screen.queryByTestId("board-task")).toBeNull();
    // The include-done toggle runs the seam's status filter.
    fireEvent.click(screen.getByTestId("board-include-done-toggle"));
    await screen.findByTestId("board-task");
    expect(screen.getByTestId("board-task-status").textContent).toBe("done");
    // Done rows carry no action controls.
    expect(screen.queryByTestId("board-complete")).toBeNull();
    expect(screen.queryByTestId("board-claim")).toBeNull();
  });

  it("my-tasks filter keeps only the signed-in user's tasks across queues (deliverable 8)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    await seedTask(stub, "Prune the roses by Villa 2", { team: "gardening" });
    const created = await seedTask(stub, "Straighten the villa 7 signpost");
    const assigned = await stub.tasks.assignTask(
      created.id,
      "gardener@groundwork.test",
    );
    if (!assigned.ok) throw new Error(`stub assign failed: ${assigned.message}`);
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    // Unfiltered: the gardening-tagged task AND the owned untagged one show.
    expect((await screen.findAllByTestId("board-task")).length).toBe(2);
    fireEvent.click(screen.getByTestId("board-my-tasks-toggle"));
    await waitFor(() =>
      expect(screen.getAllByTestId("board-task")).toHaveLength(1),
    );
    // The surviving row is the owned one, in the untagged queue — the filter
    // reaches across queues (§7.10(a) check-in surface).
    expect(screen.getByTestId("board-task-description").textContent).toBe(
      "Straighten the villa 7 signpost",
    );
    expect(screen.getByTestId("board-task-owner").textContent).toContain(
      "gardener@groundwork.test",
    );
    // The gardening queue emptied because its task is not the user's.
    expect(screen.getByTestId("board-queue-gardening-empty")).toBeDefined();
  });

  it("untagged queue is present and lists only untagged tasks (deliverable 8)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    await seedTask(stub, "Hedge trim along the clubhouse path", {
      team: "gardening",
    });
    await seedTask(stub, "Mow the bowling green verge", { team: "lawn" });
    await seedTask(stub, "Sweep the lounge patio");
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    expect((await screen.findAllByTestId("board-task")).length).toBe(3);

    const gardening = within(screen.getByTestId("board-queue-gardening"));
    const lawn = within(screen.getByTestId("board-queue-lawn"));
    const untagged = within(screen.getByTestId("board-queue-untagged"));
    expect(gardening.getAllByTestId("board-task-description")).toHaveLength(1);
    expect(
      gardening.getByTestId("board-task-description").textContent,
    ).toContain("Hedge trim");
    expect(lawn.getAllByTestId("board-task-description")).toHaveLength(1);
    expect(untagged.getAllByTestId("board-task-description")).toHaveLength(1);
    expect(
      untagged.getByTestId("board-task-description").textContent,
    ).toContain("Sweep the lounge patio");
  });

  it("specialty filter narrows every queue through the seam and restores on All specialties (deliverable 8)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    await seedTask(stub, "Adjust the sprinkler head", {
      specialtyTags: ["irrigation"],
    });
    await seedTask(stub, "Plant spring bulbs", {
      team: "gardening",
      specialtyTags: ["irrigation", "planting"],
    });
    await seedTask(stub, "Sweep the patio");
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    expect((await screen.findAllByTestId("board-task")).length).toBe(3);

    // The select offers the specialty tags observed on the board.
    const select = screen.getByTestId(
      "board-specialty-select",
    ) as HTMLSelectElement;
    const values = [...select.options].map((option) => option.value);
    expect(values).toContain("irrigation");
    expect(values).toContain("planting");

    // Selecting a tag narrows both queues through the seam's filter.
    fireEvent.change(select, { target: { value: "irrigation" } });
    await waitFor(() =>
      expect(screen.getAllByTestId("board-task")).toHaveLength(2),
    );
    const descriptions = screen
      .getAllByTestId("board-task-description")
      .map((node) => node.textContent);
    expect(descriptions).toContain("Adjust the sprinkler head");
    expect(descriptions).toContain("Plant spring bulbs");
    expect(descriptions).not.toContain("Sweep the patio");

    // All specialties restores the full board.
    fireEvent.change(select, { target: { value: "" } });
    await waitFor(() =>
      expect(screen.getAllByTestId("board-task")).toHaveLength(3),
    );
  });

  it("renders a plain-text empty state per queue when there is nothing (deliverable 8)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    expect(
      (await screen.findByTestId("board-queue-gardening-empty")).textContent,
    ).toBe("No open tasks");
    expect(screen.getByTestId("board-queue-lawn-empty").textContent).toBe(
      "No open tasks",
    );
    expect(screen.getByTestId("board-queue-untagged-empty").textContent).toBe(
      "No open tasks",
    );
    expect(screen.queryByTestId("board-task")).toBeNull();
  });

  it("surfaces a seam refusal in the DOM instead of guessing (F-004 honesty)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    await seedTask(stub, "Paint the fence by the gate");
    const session = await makeSession(stub, "gardener@groundwork.test");
    const refusing: GroundworkTasks = {
      ...stub.tasks,
      claimTask: async () => ({
        ok: false,
        reason: "invalid-input",
        message: "Task was already claimed",
      }),
    };
    render(
      <BoardScreen
        session={session}
        tasks={refusing}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    fireEvent.click(screen.getByTestId("board-claim"));
    const alert = await screen.findByTestId("board-action-error");
    expect(alert.textContent).toBe("Task was already claimed");
  });

  it("rows show description, short date, and specialty tags (deliverable 2)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    const created = await seedTask(stub, "Descale the greenhouse irrigation", {
      specialtyTags: ["irrigation"],
    });
    expect(Number.isNaN(new Date(created.createdAt).getTime())).toBe(false);
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    expect(screen.getByTestId("board-task-description").textContent).toBe(
      "Descale the greenhouse irrigation",
    );
    expect(screen.getByTestId("board-task-date").textContent).toMatch(
      /^\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4}$/,
    );
    expect(screen.getByTestId("board-task-tags").textContent).toContain(
      "irrigation",
    );
    expect(screen.getByTestId("board-task-status").textContent).toBe("new");
  });

  it("shows an honest load error when the seam refuses the queues", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const failing: GroundworkTasks = {
      ...stub.tasks,
      listQueues: async () => ({
        ok: false,
        reason: "unavailable",
        message: "Data layer unavailable",
      }),
    };
    render(
      <BoardScreen
        session={session}
        tasks={failing}
        accounts={stub.accounts}
      />,
    );
    const alert = await screen.findByTestId("board-error");
    expect(alert.textContent).toBe("Data layer unavailable");
    expect(screen.queryByTestId("board-task")).toBeNull();
  });

  // gv-tester adversarial blocks (F-022): the board-level wiring of the
  // PM-side Complete path, Release (D3), and re-assign — none of which the
  // spec's named tests pin directly.

  it("PM sees Complete/Release/Assign on another user's assigned task and completes it through the board (role gating)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    const created = await seedTask(stub, "Repot the citrus trees by the hall");
    const assigned = await stub.tasks.assignTask(
      created.id,
      "gardener@groundwork.test",
    );
    if (!assigned.ok) throw new Error(`stub assign failed: ${assigned.message}`);
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    // PM affordances on a task they do not own: Complete + Release (owner or
    // PM) and the assign picker (re-assign, legal from "assigned").
    expect(screen.getByTestId("board-complete")).toBeDefined();
    expect(screen.getByTestId("board-release")).toBeDefined();
    expect(screen.getByTestId("board-assign-select")).toBeDefined();
    // No "(you)" marker — the owner is the gardener, not the PM.
    expect(screen.getByTestId("board-task-owner").textContent).toContain(
      "gardener@groundwork.test",
    );
    expect(screen.getByTestId("board-task-owner").textContent).not.toContain(
      "(you)",
    );
    fireEvent.click(screen.getByTestId("board-complete"));
    const empty = await screen.findByTestId("board-queue-untagged-empty");
    expect(empty.textContent).toBe("No open tasks");
    // Done work stays reachable, and the owner line still names the gardener.
    fireEvent.click(screen.getByTestId("board-include-done-toggle"));
    await screen.findByTestId("board-task");
    expect(screen.getByTestId("board-task-status").textContent).toBe("done");
    expect(screen.getByTestId("board-task-owner").textContent).toContain(
      "gardener@groundwork.test",
    );
  });

  it("release returns the task to new with no owner and the Claim control back (D3 wiring)", async () => {
    const stub = createStubData();
    await makeSession(stub, "gardener@groundwork.test");
    await seedTask(stub, "Clear the leaves from the gutter");
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    fireEvent.click(screen.getByTestId("board-claim"));
    await screen.findByTestId("board-release");
    fireEvent.click(screen.getByTestId("board-release"));
    // Refetch lands: back to "new", owner line gone, claimable again.
    await waitFor(() =>
      expect(screen.getByTestId("board-task-status").textContent).toBe("new"),
    );
    expect(screen.queryByTestId("board-task-owner")).toBeNull();
    expect(screen.queryByTestId("board-release")).toBeNull();
    expect(screen.getByTestId("board-claim")).toBeDefined();
    expect(screen.queryByTestId("board-complete")).toBeNull();
  });

  it("PM re-assigns an owned task through the picker and the owner line follows (F-021 re-assign)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    const created = await seedTask(stub, "Reseed the bare patch by the gate");
    const assigned = await stub.tasks.assignTask(
      created.id,
      "gardener@groundwork.test",
    );
    if (!assigned.ok) throw new Error(`stub assign failed: ${assigned.message}`);
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <BoardScreen
        session={session}
        tasks={stub.tasks}
        accounts={stub.accounts}
      />,
    );
    await screen.findByTestId("board-task");
    expect(screen.getByTestId("board-task-owner").textContent).toContain(
      "gardener@groundwork.test",
    );
    fireEvent.change(screen.getByTestId("board-assign-select"), {
      target: { value: "lawn@groundwork.test" },
    });
    fireEvent.click(screen.getByTestId("board-assign-button"));
    await waitFor(() =>
      expect(screen.getByTestId("board-task-owner").textContent).toBe(
        "Owner: lawn@groundwork.test",
      ),
    );
    expect(screen.getByTestId("board-task-status").textContent).toBe(
      "assigned",
    );
    expect(screen.queryByTestId("board-claim")).toBeNull();
  });
});

/** Type-level guard: a GroundworkUser list shape used by the picker tests. */
export type StaffList = GroundworkUser[];
