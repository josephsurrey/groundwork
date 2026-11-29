// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import CaptureScreen from "./CaptureScreen";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import type {
  GroundworkCreateTaskResult,
  GroundworkTasks,
} from "./data/types";

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
});

/** A full ok result, so the mock's resolve type stays honest. */
function okResult(): GroundworkCreateTaskResult {
  return {
    ok: true,
    task: {
      id: "capture-test-1",
      villageKey: "default",
      description: "",
      photoRefs: [],
      location: { source: "none" },
      status: "new",
      createdBy: "gardener@groundwork.test",
      createdAt: new Date().toISOString(),
    },
  };
}

/** Tasks double with call recording; returns the given result on create. */
function mockTasks(result: GroundworkCreateTaskResult): GroundworkTasks {
  return {
    createTask: vi.fn<GroundworkTasks["createTask"]>(async () => result),
    listRecentTasks: vi.fn(),
  };
}

function fillDescription(value: string) {
  fireEvent.change(screen.getByLabelText("Description", { exact: true }), {
    target: { value },
  });
}

describe("CaptureScreen (F-008)", () => {
  it("keeps submit disabled while the description is empty, hint visible", () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} />);

    const submit = screen.getByRole("button", { name: "Capture task" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("capture-description-hint").textContent).toContain(
      "Required",
    );

    fillDescription("   "); // whitespace only is still empty
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(tasks.createTask).not.toHaveBeenCalled();
  });

  it("reveals and hides the resident fields behind the toggle", () => {
    render(<CaptureScreen tasks={mockTasks(okResult())} />);

    expect(screen.queryByLabelText("Unit number (optional)")).toBeNull();
    expect(screen.queryByLabelText("Lumin reference (optional)")).toBeNull();
    expect(screen.queryByLabelText("Requester name (optional)")).toBeNull();

    fireEvent.click(screen.getByLabelText("Resident request?"));
    expect(screen.getByLabelText("Unit number (optional)")).toBeDefined();
    expect(screen.getByLabelText("Lumin reference (optional)")).toBeDefined();
    expect(screen.getByLabelText("Requester name (optional)")).toBeDefined();

    fireEvent.click(screen.getByLabelText("Resident request?"));
    expect(screen.queryByLabelText("Unit number (optional)")).toBeNull();
  });

  it("submits without a resident field when the toggle stays closed", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} />);

    fillDescription("Trim the hedge along the clubhouse path");
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Trim the hedge along the clubhouse path",
    });
  });

  it("calls the seam with the entered resident fields and shows the placeholder confirmation", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} />);

    fillDescription("Clear fallen leaves from unit 12 walkway");
    fireEvent.click(screen.getByLabelText("Resident request?"));
    fireEvent.change(screen.getByLabelText("Unit number (optional)"), {
      target: { value: "12" },
    });
    fireEvent.change(screen.getByLabelText("Lumin reference (optional)"), {
      target: { value: "LUM-0042" },
    });
    // Requester name left empty: optional per §7.7, dropped from the input.
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-confirmation");
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Clear fallen leaves from unit 12 walkway",
      resident: { unit: "12", luminRef: "LUM-0042" },
    });
    expect(screen.getByTestId("capture-confirmation").textContent).toBe(
      "Task captured.",
    );
    // The form resets so the next capture starts clean.
    expect(
      (screen.getByLabelText("Description", { exact: true }) as HTMLInputElement)
        .value,
    ).toBe("");
  });

  it("renders the refusal message as visible error text", async () => {
    const tasks = mockTasks({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task. Try again.",
    });
    render(<CaptureScreen tasks={tasks} />);

    fillDescription("Fix the loose paver by the pond");
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-error");
    expect(screen.getByRole("alert").textContent).toBe(
      "Could not save the task. Try again.",
    );
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
  });

  it("captures against the real stub seam end to end", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture staff sign-in failed");
    render(<CaptureScreen tasks={layer.tasks} />);

    fillDescription("Replace the cracked tub trug by the potting bench");
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-confirmation");
    const recent = await layer.tasks.listRecentTasks(10);
    if (!recent.ok) throw new Error("stub list failed");
    expect(recent.tasks).toHaveLength(1);
    expect(recent.tasks[0]?.description).toBe(
      "Replace the cracked tub trug by the potting bench",
    );
    expect(recent.tasks[0]?.createdBy).toBe("gardener@groundwork.test");
  });
});
