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
import { createZoneCache } from "./zone-cache";
import type {
  GroundworkCreateTaskResult,
  GroundworkListZonesResult,
  GroundworkNewTask,
  GroundworkTask,
  GroundworkTasks,
  GroundworkZone,
  GroundworkZones,
} from "./data/types";
import type { GeoReader } from "./geo";
import type { PhotoCodec, PhotoSize } from "./photo";

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
});

/** A persisted task shape the mock seam can hand back. */
function okTask(): GroundworkTask {
  return {
    id: "capture-test-1",
    villageKey: "default",
    description: "",
    photoRefs: [],
    location: { source: "none" },
    status: "new",
    createdBy: "gardener@groundwork.test",
    createdAt: new Date().toISOString(),
  };
}

/** A full ok result, so the mock's resolve type stays honest. */
function okResult(): GroundworkCreateTaskResult {
  return { ok: true, task: okTask() };
}

/** Tasks double with call recording; returns the given result on create. */
function mockTasks(result: GroundworkCreateTaskResult): GroundworkTasks {
  return {
    createTask: vi.fn<GroundworkTasks["createTask"]>(async () => result),
    listRecentTasks: vi.fn(),
    ...unusedLifecycleMethods(),
  };
}

/**
 * M3 lifecycle methods (F-021): present to satisfy the widened
 * GroundworkTasks seam type; the M2 screens under test never call them.
 */
function unusedLifecycleMethods() {
  return {
    listQueues: vi.fn(),
    claimTask: vi.fn(),
    assignTask: vi.fn(),
    releaseTask: vi.fn(),
    completeTask: vi.fn(),
    updateTaskTags: vi.fn(),
    updateTaskZone: vi.fn(),
    listTaskEvents: vi.fn(),
  };
}

/**
 * Deterministic codec double (F-009): decodes to a fixed size and re-encodes
 * to a fixed-size JPEG payload — no pixels involved anywhere.
 */
function fakeCodec(
  source: PhotoSize = { width: 800, height: 600 },
  outputBytes = 64,
): PhotoCodec {
  return {
    decodeSize: vi.fn(async () => source),
    encodeJpeg: vi.fn(async () => new Uint8Array(outputBytes)),
  };
}

/** A small fixture file; the codec never reads its bytes. */
function photoFile(name = "garden-bed.png", mime = "image/png"): File {
  return new File([new Uint8Array(512)], name, { type: mime });
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole("button", {
    name: "Capture task",
  }) as HTMLButtonElement;
}

/** Fires the photo input's change event and waits for compression to settle. */
async function attachPhoto(...files: File[]) {
  fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
    target: { files },
  });
  await waitFor(() => expect(submitButton().disabled).toBe(false));
}

function fillDescription(value: string) {
  fireEvent.change(screen.getByLabelText("Description", { exact: true }), {
    target: { value },
  });
}

describe("CaptureScreen (F-008)", () => {
  it("keeps submit disabled while the description is empty, hint visible", () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId("capture-description-hint").textContent).toContain(
      "Required",
    );

    fillDescription("   "); // whitespace only is still empty
    expect(submitButton().disabled).toBe(true);
    expect(tasks.createTask).not.toHaveBeenCalled();
  });

  it("reveals and hides the resident fields behind the toggle", () => {
    render(<CaptureScreen tasks={mockTasks(okResult())} photoCodec={fakeCodec()} />);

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
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Trim the hedge along the clubhouse path");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Trim the hedge along the clubhouse path",
      photos: [expect.objectContaining({ mime: "image/jpeg" })],
    });
  });

  it("calls the seam with the entered resident fields and shows the confirmation with reference, count, and location (F-011)", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Clear fallen leaves from unit 12 walkway");
    fireEvent.click(screen.getByLabelText("Resident request?"));
    fireEvent.change(screen.getByLabelText("Unit number (optional)"), {
      target: { value: "12" },
    });
    fireEvent.change(screen.getByLabelText("Lumin reference (optional)"), {
      target: { value: "LUM-0042" },
    });
    // Requester name left empty: optional per §7.7, dropped from the input.
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-confirmation");
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Clear fallen leaves from unit 12 walkway",
      photos: [expect.objectContaining({ mime: "image/jpeg" })],
      resident: { unit: "12", luminRef: "LUM-0042" },
    });
    expect(screen.getByTestId("capture-confirmation-text").textContent).toBe(
      "Task captured. Reference capture-test-1. 1 photo attached.",
    );
    // The mock seam stores source "none": the confirmation says so honestly.
    expect(
      screen.getByTestId("capture-confirmation-location").textContent,
    ).toBe("Location: No location.");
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
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Fix the loose paver by the pond");
    await attachPhoto(photoFile());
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
    render(<CaptureScreen tasks={layer.tasks} photoCodec={fakeCodec()} />);

    fillDescription("Replace the cracked tub trug by the potting bench");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-confirmation");
    const recent = await layer.tasks.listRecentTasks(10);
    if (!recent.ok) throw new Error("stub list failed");
    expect(recent.tasks).toHaveLength(1);
    expect(recent.tasks[0]?.description).toBe(
      "Replace the cracked tub trug by the potting bench",
    );
    expect(recent.tasks[0]?.createdBy).toBe("gardener@groundwork.test");
    // The seam received the compressed bytes: the stub's data-URL ref carries
    // the re-encoded mime (image/jpeg), not the picked file's image/png.
    expect(recent.tasks[0]?.photoRefs[0]?.startsWith("data:image/jpeg;base64,")).toBe(
      true,
    );
  });

  // ---- gv-tester additions (F-008 verification pass) ----

  it("shows a generic visible error when the seam throws (never a bare console error)", async () => {
    const tasks: GroundworkTasks = {
      createTask: vi.fn<GroundworkTasks["createTask"]>(async () => {
        throw new Error("network down");
      }),
      listRecentTasks: vi.fn(),
      ...unusedLifecycleMethods(),
    };
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Check the irrigation drip line");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-error");
    expect(screen.getByRole("alert").textContent).toBe(
      "Capture failed. Please try again.",
    );
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
  });

  it("ignores a second click while the first submit is still in flight", async () => {
    const createTask = vi.fn<GroundworkTasks["createTask"]>(
      async () => new Promise<GroundworkCreateTaskResult>(() => {}),
    );
    const tasks: GroundworkTasks = {
      createTask,
      listRecentTasks: vi.fn(),
      ...unusedLifecycleMethods(),
    };
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Sweep the potting bench");
    await attachPhoto(photoFile());
    const submit = submitButton();
    fireEvent.click(submit);
    await waitFor(() => expect(submit.disabled).toBe(true));
    fireEvent.click(submit); // disabled now — a double-tap must not queue a second call
    expect(createTask).toHaveBeenCalledTimes(1);
  });

  it("omits the resident object entirely when the toggle is open but every field is empty", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Top up the bird bath");
    fireEvent.click(screen.getByLabelText("Resident request?"));
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Top up the bird bath",
      photos: [expect.objectContaining({ mime: "image/jpeg" })],
    });
  });

  it("trims the description before it reaches the seam", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("  Water the new hedging plants  ");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Water the new hedging plants",
      photos: [expect.objectContaining({ mime: "image/jpeg" })],
    });
  });

  it("preserves the description and photo after a refusal (nothing gets lost) and a retry succeeds", async () => {
    const tasks = mockTasks({
      ok: false,
      reason: "unavailable",
      message: "Could not save the task. Try again.",
    });
    const { rerender } = render(
      <CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />,
    );

    fillDescription("Fix the loose paver by the pond");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-error");
    expect(
      (screen.getByLabelText("Description", { exact: true }) as HTMLInputElement)
        .value,
    ).toBe("Fix the loose paver by the pond");

    rerender(<CaptureScreen tasks={mockTasks(okResult())} photoCodec={fakeCodec()} />);
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-confirmation");
    expect(screen.queryByTestId("capture-error")).toBeNull();
  });

  it("clears a stale success confirmation when a later submit is refused", async () => {
    const tasks = mockTasks(okResult());
    const { rerender } = render(
      <CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />,
    );

    fillDescription("First capture goes through");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-confirmation");

    rerender(
      <CaptureScreen
        tasks={mockTasks({
          ok: false,
          reason: "unavailable",
          message: "Could not save the task. Try again.",
        })}
        photoCodec={fakeCodec()}
      />,
    );
    // A successful capture resets the form (F-009: photo included), so the
    // second attempt attaches a fresh photo before it can submit.
    fillDescription("Second capture the seam refuses");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-error");
    // A refusal must never sit beside the previous capture's success text:
    // the worker must not be able to read the screen as "both happened".
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
  });

  it("refuses an over-long description through the real stub seam, keeping the text", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture staff sign-in failed");
    render(<CaptureScreen tasks={layer.tasks} photoCodec={fakeCodec()} />);

    const longNote = "Mulch the beds along the north wall. ".repeat(60);
    fillDescription(longNote);
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-error");
    expect(screen.getByRole("alert").textContent).toContain(
      "2000 characters or fewer",
    );
    expect(
      (screen.getByLabelText("Description", { exact: true }) as HTMLInputElement)
        .value,
    ).toBe(longNote);
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
  });

  it("refuses an over-long resident field through the real stub seam", async () => {
    const layer = createStubData();
    const signedIn = await layer.auth.signIn(
      "gardener@groundwork.test",
      STUB_FIXTURE_PASSWORD,
    );
    if (!signedIn.ok) throw new Error("fixture staff sign-in failed");
    render(<CaptureScreen tasks={layer.tasks} photoCodec={fakeCodec()} />);

    fillDescription("Resident asked about the shared rose bed");
    fireEvent.click(screen.getByLabelText("Resident request?"));
    fireEvent.change(screen.getByLabelText("Unit number (optional)"), {
      target: { value: "U".repeat(201) },
    });
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-error");
    expect(screen.getByRole("alert").textContent).toContain(
      "Keep the resident unit within 200 characters",
    );
  });
});

// ---- gv-builder additions (F-009: photo attach + on-device compression) ----

describe("CaptureScreen photos (F-009)", () => {
  it("keeps submit disabled until a photo is attached, with the visible hint", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Sweep the gravel path by the sunroom");
    expect(submitButton().disabled).toBe(true);
    const hint = screen.getByTestId("capture-photo-hint");
    expect(hint.textContent).toBe("Add a photo to submit.");
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    expect(tasks.createTask).not.toHaveBeenCalled();

    await attachPhoto(photoFile());
    expect(submitButton().disabled).toBe(false);
    expect(hint.textContent).toBe("Attached 1 of 2.");
  });

  it("lists attached photos by filename, size, and dimensions", async () => {
    render(<CaptureScreen tasks={mockTasks(okResult())} photoCodec={fakeCodec()} />);

    fillDescription("Prune the wisteria over the pergola");
    await attachPhoto(photoFile("garden-bed.png"));

    const item = screen.getByTestId("capture-photo-item");
    expect(item.textContent).toContain("garden-bed.png");
    // The listed size is the compressed payload (64 B from the fake codec),
    // not the picked file's original 512 B.
    expect(item.textContent).toContain("64 B");
    expect(item.textContent).toContain("800×600");
  });

  it("refuses a non-image file by the allowlist path before any seam call", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Scan the noticeboard rota");
    // A refused file never enables submit, so no waitFor-on-enabled here.
    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: { files: [photoFile("notes.pdf", "application/pdf")] },
    });
    await screen.findByText("Photos must be JPEG, PNG, or WebP");

    expect(screen.getByRole("alert").textContent).toBe(
      "Photos must be JPEG, PNG, or WebP",
    );
    expect(screen.queryByTestId("capture-photo-list")).toBeNull();
    expect(submitButton().disabled).toBe(true);
    expect(tasks.createTask).not.toHaveBeenCalled();
  });

  it("refuses a third photo with a visible message, keeping the first two", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Photograph the broken fence line");
    await attachPhoto(photoFile("first.png"), photoFile("second.png"));
    await waitFor(() =>
      expect(screen.getAllByTestId("capture-photo-item")).toHaveLength(2),
    );

    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: { files: [photoFile("third.png")] },
    });
    await screen.findByText("Attach at most 2 photos");
    expect(screen.getAllByTestId("capture-photo-item")).toHaveLength(2);
    expect(screen.queryByText("third.png")).toBeNull();
    expect(tasks.createTask).not.toHaveBeenCalled();
  });

  it("shows the photo count in the confirmation for two photos", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Photograph the flooded border");
    await attachPhoto(photoFile("one.png"), photoFile("two.png"));
    await waitFor(() =>
      expect(screen.getAllByTestId("capture-photo-item")).toHaveLength(2),
    );
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await screen.findByTestId("capture-confirmation");
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Photograph the flooded border",
      photos: [expect.anything(), expect.anything()],
    });
    expect(screen.getByTestId("capture-confirmation-text").textContent).toBe(
      "Task captured. Reference capture-test-1. 2 photos attached.",
    );
    // The form resets, photo list included.
    expect(screen.queryByTestId("capture-photo-list")).toBeNull();
  });

  // ---- F-011: confirmation details + repeat capture ----

  it("shows the location summary the seam stored: note text, or the GPS marker for a bare fix", async () => {
    const tasks = mockTasks({
      ok: true,
      task: {
        ...okTask(),
        location: {
          source: "gps",
          lat: 51.5074,
          lon: -0.1278,
          accuracyM: 12,
          note: "Villa 12 back gate",
        },
      },
    });
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Clear the drains by the greenhouse");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-confirmation");
    expect(
      screen.getByTestId("capture-confirmation-location").textContent,
    ).toBe("Location: Villa 12 back gate.");

    // A bare fix without a note shows the GPS marker instead.
    cleanup();
    const bareTasks = mockTasks({
      ok: true,
      task: {
        ...okTask(),
        location: { source: "gps", lat: 51.5074, lon: -0.1278, accuracyM: 12 },
      },
    });
    render(<CaptureScreen tasks={bareTasks} photoCodec={fakeCodec()} />);
    fillDescription("Clear the drains by the greenhouse");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-confirmation");
    expect(
      screen.getByTestId("capture-confirmation-location").textContent,
    ).toBe("Location: GPS.");
  });

  it("'Capture another' clears the confirmation and leaves the form clean", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Trim the hedge along the clubhouse path");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));
    await screen.findByTestId("capture-confirmation");

    fireEvent.click(screen.getByTestId("capture-another"));
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
    // The form is clean and back to its starting gates: description empty,
    // photo list gone, submit disabled until the next capture is filled in.
    expect(
      (screen.getByLabelText("Description", { exact: true }) as HTMLInputElement)
        .value,
    ).toBe("");
    expect(screen.queryByTestId("capture-photo-list")).toBeNull();
    expect(submitButton().disabled).toBe(true);
  });

  it("hands the seam compressed JPEG bytes, never the picked file's bytes", async () => {
    const codec = fakeCodec({ width: 3200, height: 2400 }, 64);
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={codec} />);

    fillDescription("Log the damaged gate hinge");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Capture task" }));

    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Log the damaged gate hinge",
      photos: [
        {
          bytes: new Uint8Array(64),
          filename: "garden-bed.png",
          mime: "image/jpeg",
        },
      ],
    });
    // The codec downscaled the oversized fixture before the seam call.
    expect(codec.encodeJpeg).toHaveBeenCalledWith(
      expect.anything(),
      "image/png",
      { width: 1600, height: 1200 },
    );
  });
});

// ---- gv-tester additions (F-009 verification pass) ----

function makeGate(): { release: () => void; promise: Promise<void> } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, promise };
}

/** Codec double: each encodeJpeg call waits for the next gate in order. */
function gatedCodec(gates: Array<{ promise: Promise<void> }>): PhotoCodec {
  return {
    decodeSize: vi.fn(async (): Promise<PhotoSize> => ({
      width: 800,
      height: 600,
    })),
    encodeJpeg: vi.fn(async (): Promise<Uint8Array> => {
      const gate = gates.shift();
      if (gate) await gate.promise;
      return new Uint8Array(64);
    }),
  };
}

describe("CaptureScreen photo edges (gv-tester, F-009)", () => {
  it("three files in one pick keep the first two and refuse the overage visibly", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Photograph the collapsed drain");
    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: {
        files: [photoFile("a.png"), photoFile("b.png"), photoFile("c.png")],
      },
    });
    await screen.findByText("Attach at most 2 photos");
    await waitFor(() =>
      expect(screen.getAllByTestId("capture-photo-item")).toHaveLength(2),
    );
    expect(screen.queryByText("c.png")).toBeNull();
    expect(tasks.createTask).not.toHaveBeenCalled();
  });

  it("an empty pick is a no-op: no error, photo requirement unchanged", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Check the gate hinge");
    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: { files: [] },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(submitButton().disabled).toBe(true);
    expect(tasks.createTask).not.toHaveBeenCalled();
  });

  it("a webp photo passes the allowlist end to end", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Photograph the mossy steps");
    await attachPhoto(photoFile("steps.webp", "image/webp"));
    expect(screen.getByTestId("capture-photo-item").textContent).toContain(
      "steps.webp",
    );
    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Photograph the mossy steps",
      photos: [expect.objectContaining({ mime: "image/jpeg" })],
    });
  });

  it("submit stays disabled while a picked photo is still compressing, so a reset can never drop it", async () => {
    const tasks = mockTasks(okResult());
    const first = makeGate();
    const second = makeGate();
    render(<CaptureScreen tasks={tasks} photoCodec={gatedCodec([first, second])} />);

    fillDescription("Log the collapsed drain");
    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: { files: [photoFile("first.png")] },
    });
    // Compression pending: submit must stay disabled — a submit now would
    // snapshot the photos and the reset could silently drop a later pick.
    expect(submitButton().disabled).toBe(true);

    first.release();
    await waitFor(() => expect(submitButton().disabled).toBe(false));

    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: { files: [photoFile("second.png")] },
    });
    expect(submitButton().disabled).toBe(true);
    second.release();
    await waitFor(() => expect(submitButton().disabled).toBe(false));

    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalled());
    expect(tasks.createTask).toHaveBeenCalledWith({
      description: "Log the collapsed drain",
      photos: [expect.anything(), expect.anything()],
    });
  });

  it("the file input is disabled while a submit is in flight, so no pick can start", async () => {
    const tasks: GroundworkTasks = {
      createTask: vi.fn(
        async () => new Promise<GroundworkCreateTaskResult>(() => {}),
      ),
      listRecentTasks: vi.fn(),
      ...unusedLifecycleMethods(),
    };
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Sweep the gravel path");
    await attachPhoto(photoFile());
    const input = screen.getByLabelText("Photo", {
      exact: true,
    }) as HTMLInputElement;
    expect(input.disabled).toBe(false);

    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalledTimes(1));
    expect(input.disabled).toBe(true);
  });
});

describe("CaptureScreen location (F-010)", () => {
  /** Reader double whose fix is handed to the screen on demand. */
  function geoDouble() {
    const capture: {
      success?: (position: GeolocationPosition) => void;
      error?: (error: GeolocationPositionError) => void;
    } = {};
    const reader: GeoReader = {
      getCurrentPosition: vi.fn((success, error) => {
        capture.success = success;
        capture.error = error;
      }),
    };
    return {
      reader,
      succeed: (lat = 51.5074, lon = -0.1278, accuracy = 12) => {
        capture.success?.({
          coords: { latitude: lat, longitude: lon, accuracy },
          timestamp: Date.now(),
          toJSON: () => ({}),
        } as unknown as GeolocationPosition);
      },
      fail: (code: number) => {
        capture.error?.({
          code,
          message: `code ${code}`,
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
        } as unknown as GeolocationPositionError);
      },
    };
  }

  it("shows the GPS readout on success and submits with source gps + coords", async () => {
    const tasks = mockTasks(okResult());
    const double = geoDouble();
    render(
      <CaptureScreen
        tasks={tasks}
        photoCodec={fakeCodec()}
        geo={double.reader}
      />,
    );

    fillDescription("Clear the drains by the greenhouse");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    double.succeed(); // resolves the captured fix
    await waitFor(() =>
      expect(
        screen.getByTestId("capture-geo-readout").textContent,
      ).toBe("GPS: 51.5074, -0.1278 ±12 m"),
    );

    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalledTimes(1));
    expect(tasks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        location: {
          source: "gps",
          lat: 51.5074,
          lon: -0.1278,
          accuracyM: 12,
        },
      }),
    );
  });

  it("keeps the note with a GPS fix: both reach the seam, source stays gps", async () => {
    const tasks = mockTasks(okResult());
    const double = geoDouble();
    render(
      <CaptureScreen
        tasks={tasks}
        photoCodec={fakeCodec()}
        geo={double.reader}
      />,
    );

    fillDescription("Replace the broken gate latch");
    await attachPhoto(photoFile());
    fireEvent.change(screen.getByLabelText(/Where is it\?/), {
      target: { value: "Villa 12 back gate" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    double.succeed(); // resolves the captured fix
    await screen.findByTestId("capture-geo-readout");
    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalledTimes(1));
    expect(tasks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        location: {
          source: "gps",
          lat: 51.5074,
          lon: -0.1278,
          accuracyM: 12,
          note: "Villa 12 back gate",
        },
      }),
    );
  });

  it("submits with a manual note alone: source manual, no coords", async () => {
    const tasks = mockTasks(okResult());
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Clear the fallen leaves");
    await attachPhoto(photoFile());
    fireEvent.change(screen.getByLabelText(/Where is it\?/), {
      target: { value: "  Behind the bowling green shed  " },
    });
    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalledTimes(1));
    expect(tasks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({
        location: { source: "manual", note: "Behind the bowling green shed" },
      }),
    );
  });

  it("submits with source none when GPS fails and nothing is typed — the flow never blocks", async () => {
    const tasks = mockTasks(okResult());
    const double = geoDouble();
    render(
      <CaptureScreen
        tasks={tasks}
        photoCodec={fakeCodec()}
        geo={double.reader}
      />,
    );

    fillDescription("Sweep the gravel path");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    double.fail(1); // permission denied
    await screen.findByText(
      "Location unavailable — you can type where this is",
    );

    // Non-blocking: submit is fully available after the failure.
    expect(submitButton().disabled).toBe(false);
    expect(screen.queryByTestId("capture-geo-readout")).toBeNull();
    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalledTimes(1));
    const input = vi.mocked(tasks.createTask).mock.calls[0]?.[0];
    expect(input.location).toBeUndefined(); // seam defaults it to source "none"
    // The failure text and the success confirmation are never shown together.
    await screen.findByTestId("capture-confirmation");
    expect(screen.queryByTestId("capture-geo-error")).toBeNull();
  });

  it("clears the GPS readout with the rest of the form after a successful submit", async () => {
    const tasks = mockTasks(okResult());
    const double = geoDouble();
    render(
      <CaptureScreen
        tasks={tasks}
        photoCodec={fakeCodec()}
        geo={double.reader}
      />,
    );

    fillDescription("Log the collapsed drain");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    double.succeed(); // resolves the captured fix
    await screen.findByTestId("capture-geo-readout");
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");

    expect(screen.queryByTestId("capture-geo-readout")).toBeNull();
    expect(
      (screen.getByLabelText(/Where is it\?/) as HTMLInputElement).value,
    ).toBe("");
    // And the next capture starts with no location at all.
    fillDescription("Second task");
    await attachPhoto(photoFile());
    fireEvent.click(submitButton());
    await waitFor(() => expect(tasks.createTask).toHaveBeenCalledTimes(2));
    const second = vi.mocked(tasks.createTask).mock.calls[1]?.[0];
    expect(second.location).toBeUndefined();
  });

  it("discards a fix still in flight when the form resets after submit", async () => {
    const tasks = mockTasks(okResult());
    // Holder object so TS doesn't narrow the callback-assigned field to never.
    const pending: { success?: (position: GeolocationPosition) => void } = {};
    const reader: GeoReader = {
      getCurrentPosition: vi.fn((success) => {
        pending.success = success;
      }),
    };
    render(
      <CaptureScreen tasks={tasks} photoCodec={fakeCodec()} geo={reader} />,
    );

    fillDescription("Log the blocked gully");
    await attachPhoto(photoFile());
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    fireEvent.click(submitButton()); // submits while the fix is pending
    await screen.findByTestId("capture-confirmation");

    pending.success?.({
      coords: { latitude: 51.5, longitude: -0.1, accuracy: 5 },
      timestamp: Date.now(),
      toJSON: () => {},
    } as unknown as GeolocationPosition);
    await waitFor(() => expect(screen.queryByTestId("capture-geo-readout")).toBeNull());
    // The stale fix never reaches the seam for THIS capture either.
    const first = vi.mocked(tasks.createTask).mock.calls[0]?.[0];
    expect(first.location).toBeUndefined();
  });

  // gv-tester (F-010): the builder claimed the geo button is "disabled while a
  // fix is in flight or the form is busy" — that gating was untested.
  it("disables the geo button while locating, compressing, and submitting", async () => {
    let resolveCreate: (r: GroundworkCreateTaskResult) => void = () => {};
    const tasks: GroundworkTasks = {
      createTask: vi.fn(
        () =>
          new Promise<GroundworkCreateTaskResult>((resolve) => {
            resolveCreate = resolve;
          }),
      ),
      listRecentTasks: vi.fn(),
      ...unusedLifecycleMethods(),
    };
    let resolveEncode: (bytes: Uint8Array) => void = () => {};
    const codec: PhotoCodec = {
      decodeSize: vi.fn(async () => ({ width: 800, height: 600 })),
      encodeJpeg: vi.fn(
        () =>
          new Promise<Uint8Array>((resolve) => {
            resolveEncode = resolve;
          }),
      ),
    };
    const double = geoDouble();
    render(<CaptureScreen tasks={tasks} photoCodec={codec} geo={double.reader} />);
    const geoButton = () =>
      screen.getByTestId("capture-geo-button") as HTMLButtonElement;

    fillDescription("Tie back the rose hedge");
    fireEvent.change(screen.getByLabelText(/Where is it\?/), {
      target: { value: "Rose arch" },
    });

    // Locating: the in-flight fix disables the button and relabels it.
    fireEvent.click(geoButton());
    expect(geoButton().disabled).toBe(true);
    expect(geoButton().textContent).toContain("Finding your location");
    double.succeed();
    await waitFor(() => expect(geoButton().disabled).toBe(false));
    expect(geoButton().textContent).toContain("Use my location");

    // Compressing: a pending encode disables the geo button too.
    fireEvent.change(screen.getByLabelText("Photo", { exact: true }), {
      target: { files: [photoFile()] },
    });
    await waitFor(() => expect(geoButton().disabled).toBe(true));
    resolveEncode(new Uint8Array(64));
    await waitFor(() => expect(geoButton().disabled).toBe(false));

    // Submitting: a pending createTask disables the geo button.
    fireEvent.click(submitButton());
    await waitFor(() => expect(geoButton().disabled).toBe(true));
    resolveCreate(okResult());
    await screen.findByTestId("capture-confirmation");
    expect(geoButton().disabled).toBe(false);
  });

  // gv-tester (F-010): the F-009 photo-required gate must survive the new
  // location inputs — a GPS fix and a note can never substitute for a photo.
  it("keeps submit disabled with a GPS fix and a note but no photo", async () => {
    const tasks = mockTasks(okResult());
    const double = geoDouble();
    render(
      <CaptureScreen
        tasks={tasks}
        photoCodec={fakeCodec()}
        geo={double.reader}
      />,
    );

    fillDescription("Clear the ivy from the noticeboard");
    fireEvent.change(screen.getByLabelText(/Where is it\?/), {
      target: { value: "Villa 12 back gate" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    double.succeed();
    await screen.findByTestId("capture-geo-readout");

    expect(submitButton().disabled).toBe(true);
    fireEvent.click(submitButton()); // a forced click must not reach the seam
    expect(tasks.createTask).not.toHaveBeenCalled();
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
  });

  // gv-tester (F-010): the note cap (500 chars) is a new visible refusal a
  // user can trigger from this form — the seam's message must be shown, the
  // form kept, and recovery possible without retyping everything.
  it("shows the note-cap refusal, keeps the form, and recovers on the next submit", async () => {
    const tasks = mockTasks(okResult());
    vi.mocked(tasks.createTask).mockImplementationOnce(async () => ({
      ok: false,
      reason: "invalid-input",
      message: "Keep the location note within 500 characters",
    }));
    render(<CaptureScreen tasks={tasks} photoCodec={fakeCodec()} />);

    fillDescription("Clear the ivy from the noticeboard");
    await attachPhoto(photoFile());
    fireEvent.change(screen.getByLabelText(/Where is it\?/), {
      target: { value: "x".repeat(501) },
    });
    fireEvent.click(submitButton());
    await screen.findByText("Keep the location note within 500 characters");

    // Refused, not captured: no confirmation beside the refusal, and the form
    // (description + photo + note) is still intact for correction.
    expect(screen.queryByTestId("capture-confirmation")).toBeNull();
    expect(
      (screen.getByLabelText("Description", { exact: true }) as HTMLInputElement)
        .value,
    ).toBe("Clear the ivy from the noticeboard");
    expect(
      (screen.getByLabelText(/Where is it\?/) as HTMLInputElement).value,
    ).toBe("x".repeat(501));

    // Recovery: trimming the note under the cap lets the same submit through.
    fireEvent.change(screen.getByLabelText(/Where is it\?/), {
      target: { value: "Villa 12 back gate" },
    });
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");
    // Call 1 was the refused attempt (the seam is what refused it); call 2
    // carried the corrected note and landed.
    expect(tasks.createTask).toHaveBeenCalledTimes(2);
    expect(tasks.createTask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        location: { source: "manual", note: "Villa 12 back gate" },
      }),
    );
  });

  // F-017 (discharging F-012 disposition (2)): the success readout lacked
  // role="status", so screen-reader users got a silent success while the
  // error readout announced. Both readouts must be live regions (a11y/DOM
  // asserts only — no screenshots, no pixels).
  describe("geo readout semantics (F-017)", () => {
    it("exposes the GPS success readout as a live region (role=status)", async () => {
      const tasks = mockTasks(okResult());
      const double = geoDouble();
      render(
        <CaptureScreen
          tasks={tasks}
          photoCodec={fakeCodec()}
          geo={double.reader}
        />,
      );

      fillDescription("Log the cracked manhole cover");
      await attachPhoto(photoFile());
      fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
      double.succeed(); // resolves the captured fix
      await screen.findByTestId("capture-geo-readout");

      // role="status" is an implicitly polite live region — the error
      // readout's exact pattern, mirrored onto the success readout.
      const readout = screen.getByTestId("capture-geo-readout");
      expect(readout.getAttribute("role")).toBe("status");
      // And it resolves through the accessibility tree as the status role.
      // (F-036 added the sync panel — a second status region on this
      // screen — so the readout is asserted as one OF the status regions.)
      expect(screen.getAllByRole("status")).toContain(readout);
    });

    it("keeps the GPS error readout as a live region (regression guard)", async () => {
      const tasks = mockTasks(okResult());
      const double = geoDouble();
      render(
        <CaptureScreen
          tasks={tasks}
          photoCodec={fakeCodec()}
          geo={double.reader}
        />,
      );

      fillDescription("Log the collapsed drain");
      await attachPhoto(photoFile());
      fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
      double.fail(1); // permission denied
      await screen.findByTestId("capture-geo-error");

      const readout = screen.getByTestId("capture-geo-error");
      expect(readout.getAttribute("role")).toBe("status");
      // F-036: the sync panel is a second status region on this screen, so
      // the error readout is asserted as one OF the status regions.
      expect(screen.getAllByRole("status")).toContain(readout);
    });
  });
});

describe("CaptureScreen zone assignment (F-048)", () => {
  const ZONE_A: GroundworkZone = {
    id: "zone-alpha",
    villageKey: "default",
    kind: "zone",
    name: "Alpha Park",
    points: [
      { lat: -37.8136, lon: 144.9631 },
      { lat: -37.813, lon: 144.9631 },
      { lat: -37.813, lon: 144.964 },
    ],
    createdBy: "pm@groundwork.test",
    createdAt: "2026-12-04T09:00:00.000Z",
    retired: false,
  };
  const VILLA_12: GroundworkZone = {
    ...ZONE_A,
    id: "zone-villa-12",
    kind: "villa",
    name: "Villa 12",
    points: [{ lat: -37.8128, lon: 144.9635 }],
  };

  function mockZones(zones: GroundworkZone[]): GroundworkZones {
    return {
      listActiveZones: vi.fn(
        async (): Promise<GroundworkListZonesResult> => ({ ok: true, zones }),
      ),
      getZone: vi.fn(),
      createZone: vi.fn(),
      updateZone: vi.fn(),
      retireZone: vi.fn(),
    };
  }

  /** Refused zones read (the offline F-045 refusal, no cache). */
  function refusedZones(): GroundworkZones {
    return {
      listActiveZones: vi.fn(async () => ({
        ok: false as const,
        reason: "unavailable" as const,
        message: "Zones need a connection",
      })),
      getZone: vi.fn(),
      createZone: vi.fn(),
      updateZone: vi.fn(),
      retireZone: vi.fn(),
    };
  }

  /** GeoReader double: resolves immediately with the given fix. */
  function fakeGeo(lat: number, lon: number): GeoReader {
    return {
      getCurrentPosition(success) {
        success({
          coords: { latitude: lat, longitude: lon, accuracy: 5 },
          timestamp: Date.now(),
        } as GeolocationPosition);
      },
    };
  }

  it("the zone picker lists active zones (name-ordered) with a No zone option", async () => {
    render(
      <CaptureScreen
        tasks={mockTasks(okResult())}
        zones={mockZones([VILLA_12, ZONE_A])}
        photoCodec={fakeCodec()}
      />,
    );
    const picker = await screen.findByTestId("capture-zone-select");
    const options = Array.from(picker.querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(options).toEqual(["No zone", "Alpha Park", "Villa 12"]);
  });

  it("selecting a zone attaches it to the submitted task; the confirmation names it", async () => {
    const tasks = mockTasks({
      ok: true,
      // The real adapters echo the stored task back with its zone (both
      // seam paths set task.zoneId); the double mirrors that contract.
      task: { ...okTask(), zoneId: "zone-alpha" },
    });
    render(
      <CaptureScreen
        tasks={tasks}
        zones={mockZones([ZONE_A, VILLA_12])}
        photoCodec={fakeCodec()}
      />,
    );
    await screen.findByTestId("capture-zone-select");
    fireEvent.change(screen.getByTestId("capture-zone-select"), {
      target: { value: "zone-alpha" },
    });
    fillDescription("Clear the drains");
    await attachPhoto(photoFile());
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");
    expect(tasks.createTask).toHaveBeenCalledWith(
      expect.objectContaining({ zoneId: "zone-alpha" }),
    );
    expect(screen.getByTestId("capture-confirmation-zone").textContent).toBe(
      "Zone: Alpha Park.",
    );
  });

  it("capture without a zone omits the reference (M2 regression guard)", async () => {
    const tasks = mockTasks(okResult());
    render(
      <CaptureScreen
        tasks={tasks}
        zones={mockZones([ZONE_A])}
        photoCodec={fakeCodec()}
      />,
    );
    await screen.findByTestId("capture-zone-select");
    fillDescription("Log the fallen branch");
    await attachPhoto(photoFile());
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");
    const call = vi.mocked(tasks.createTask).mock.calls[0][0] as GroundworkNewTask;
    expect(call.zoneId).toBeUndefined();
    expect(screen.queryByTestId("capture-confirmation-zone")).toBeNull();
  });

  it("an offline zones refusal with no cache shows the note, capture still works", async () => {
    const tasks = mockTasks(okResult());
    render(
      <CaptureScreen
        tasks={tasks}
        zones={refusedZones()}
        photoCodec={fakeCodec()}
      />,
    );
    const note = await screen.findByTestId("capture-zone-note");
    expect(note.textContent).toContain("Zones need a connection");
    // The picker still renders (No zone only); capture proceeds.
    const picker = screen.getByTestId("capture-zone-select");
    expect(picker.querySelectorAll("option")).toHaveLength(1);
    fillDescription("Log the fallen branch");
    await attachPhoto(photoFile());
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");
    expect(tasks.createTask).toHaveBeenCalled();
  });

  it("a GPS fix inside a zone polygon suggests it; accept attaches, dismiss keeps", async () => {
    const tasks = mockTasks(okResult());
    // Fix inside ZONE_A's triangle (point-in-polygon verified in zone-resolve.test.ts).
    const first = render(
      <CaptureScreen
        tasks={tasks}
        zones={mockZones([ZONE_A, VILLA_12])}
        photoCodec={fakeCodec()}
        geo={fakeGeo(-37.8132, 144.9635)}
      />,
    );
    // A fix only exists after the user asks for one (F-010's explicit
    // "Use my location" tap — the app never auto-requests on mount).
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    const suggestion = await screen.findByTestId("capture-zone-suggestion");
    expect(suggestion.textContent).toContain("Suggested: Alpha Park");
    // Dismiss: nothing attaches; the suggestion row leaves the DOM.
    fireEvent.click(screen.getByTestId("capture-zone-suggest-dismiss"));
    expect(screen.queryByTestId("capture-zone-suggestion")).toBeNull();
    expect(screen.getByTestId("capture-zone-select")).toHaveProperty(
      "value",
      "",
    );
    fillDescription("Clear the drains");
    await attachPhoto(photoFile());
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");
    const dismissedCall = vi.mocked(tasks.createTask).mock.calls[0][0] as GroundworkNewTask;
    expect(dismissedCall.zoneId).toBeUndefined();
    first.unmount();

    // Accept (fresh render): the picker takes the suggested zone.
    const tasks2 = mockTasks(okResult());
    render(
      <CaptureScreen
        tasks={tasks2}
        zones={mockZones([ZONE_A, VILLA_12])}
        photoCodec={fakeCodec()}
        geo={fakeGeo(-37.8132, 144.9635)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    await screen.findByTestId("capture-zone-suggestion");
    fireEvent.click(screen.getByTestId("capture-zone-suggest-accept"));
    expect(screen.queryByTestId("capture-zone-suggestion")).toBeNull();
    expect(screen.getByTestId("capture-zone-select")).toHaveProperty(
      "value",
      "zone-alpha",
    );
  });

  it("an offline refusal with a seeded cache serves the cached zones (deliverable 5)", async () => {
    const tasks = mockTasks(okResult());
    // Seed the last-known cache directly (the online mount's write path is
    // exercised by every other test here via the seam's ok read).
    const map = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (key) => map.get(key) ?? null,
      key: () => null,
      removeItem: (key) => void map.delete(key),
      setItem: (key, value) => void map.set(key, value),
    };
    createZoneCache(storage).write([ZONE_A]);
    render(
      <CaptureScreen
        tasks={tasks}
        zones={refusedZones()}
        zoneCache={createZoneCache(storage)}
        photoCodec={fakeCodec()}
      />,
    );
    const picker = await screen.findByTestId("capture-zone-select");
    const options = Array.from(picker.querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(options).toEqual(["No zone", "Alpha Park"]);
    // A cache hit is not a refusal: no note shows.
    expect(screen.queryByTestId("capture-zone-note")).toBeNull();
  });

  it("a GPS fix never suggests once a zone is already picked (never overwrites a choice)", async () => {
    const tasks = mockTasks(okResult());
    render(
      <CaptureScreen
        tasks={tasks}
        zones={mockZones([ZONE_A, VILLA_12])}
        photoCodec={fakeCodec()}
        geo={fakeGeo(-37.8132, 144.9635)}
      />,
    );
    await screen.findByTestId("capture-zone-select");
    // A fix only exists after the user asks for one (F-010's tap; the
    // fakeGeo double resolves it immediately).
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    // The fix arrives immediately (fakeGeo resolves synchronously), so the
    // suggestion shows first; the user then picks a DIFFERENT zone manually.
    await screen.findByTestId("capture-zone-suggestion");
    fireEvent.change(screen.getByTestId("capture-zone-select"), {
      target: { value: "zone-villa-12" },
    });
    // The suggestion leaves the DOM — the manual choice wins.
    expect(screen.queryByTestId("capture-zone-suggestion")).toBeNull();
    fillDescription("Clear the drains");
    await attachPhoto(photoFile());
    fireEvent.click(submitButton());
    await screen.findByTestId("capture-confirmation");
    const call = vi.mocked(tasks.createTask).mock.calls[0][0] as GroundworkNewTask;
    expect(call.zoneId).toBe("zone-villa-12");
  });

  it("a new GPS fix re-arms a dismissed suggestion (per-fix dismiss)", async () => {
    const tasks = mockTasks(okResult());
    let fixLat = -37.8132;
    const movingGeo: GeoReader = {
      getCurrentPosition(success) {
        success({
          coords: { latitude: fixLat, longitude: 144.9635, accuracy: 5 },
          timestamp: Date.now(),
        } as GeolocationPosition);
      },
    };
    render(
      <CaptureScreen
        tasks={tasks}
        zones={mockZones([ZONE_A, VILLA_12])}
        photoCodec={fakeCodec()}
        geo={movingGeo}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    await screen.findByTestId("capture-zone-suggestion");
    fireEvent.click(screen.getByTestId("capture-zone-suggest-dismiss"));
    expect(screen.queryByTestId("capture-zone-suggestion")).toBeNull();
    // A NEW fix re-arms the suggestion (the dismissed flag is per-fix).
    fixLat = -37.8131;
    fireEvent.click(screen.getByRole("button", { name: "Use my location" }));
    await screen.findByTestId("capture-zone-suggestion");
    // Accept on the re-armed suggestion.
    fireEvent.click(screen.getByTestId("capture-zone-suggest-accept"));
    expect(screen.getByTestId("capture-zone-select")).toHaveProperty(
      "value",
      "zone-alpha",
    );
  });
});
