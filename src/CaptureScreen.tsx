import { useState } from "react";
import type { FormEvent } from "react";
import { data } from "./data";
import type {
  GroundworkNewTask,
  GroundworkTaskResident,
  GroundworkTasks,
} from "./data/types";

interface CaptureScreenProps {
  /** Injectable for tests; defaults to the app's data layer. */
  tasks?: GroundworkTasks;
}

/**
 * Capture screen (F-008): text-first quick capture at #/capture, reachable by
 * any signed-in staff member (capture is staff-wide; the PM gate stays
 * accounts-only). The description is required and the submit button stays
 * disabled until it is filled. Resident-request fields sit behind an explicit
 * toggle, collapsed by default (minimal-PII default, §7.7/§10.1); the
 * requester's name is optional per §7.7. Photos (F-009), GPS (F-010), and the
 * confirmation details (F-011) arrive later — the confirmation here is a
 * deliberate placeholder.
 */
export default function CaptureScreen({
  tasks = data.tasks,
}: CaptureScreenProps) {
  const [description, setDescription] = useState("");
  const [residentOpen, setResidentOpen] = useState(false);
  const [unit, setUnit] = useState("");
  const [luminRef, setLuminRef] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [captured, setCaptured] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const descriptionFilled = description.trim().length > 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || !descriptionFilled) return;
    setSubmitting(true);
    setError(null);
    try {
      const input: GroundworkNewTask = { description: description.trim() };
      if (residentOpen) {
        // Optional fields: trimmed, empty ones dropped (mirrors the seam).
        const resident: GroundworkTaskResident = {};
        if (unit.trim().length > 0) resident.unit = unit.trim();
        if (luminRef.trim().length > 0) resident.luminRef = luminRef.trim();
        if (requesterName.trim().length > 0) {
          resident.requesterName = requesterName.trim();
        }
        if (Object.keys(resident).length > 0) input.resident = resident;
      }
      const result = await tasks.createTask(input);
      if (!result.ok) {
        // F-008 (tester fix, 2026-11-30): drop any previous capture's stale
        // "Task captured." — a refusal must never sit beside a success text,
        // or the screen reads as if the refused capture also landed.
        setCaptured(false);
        setError(result.message);
      } else {
        setCaptured(true);
        setDescription("");
        setUnit("");
        setLuminRef("");
        setRequesterName("");
        setResidentOpen(false);
      }
    } catch {
      setError("Capture failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section data-testid="capture-screen" aria-labelledby="capture-heading">
      <h1 id="capture-heading">Capture a task</h1>
      {captured === false ? null : (
        <p role="status" data-testid="capture-confirmation">
          Task captured.
        </p>
      )}
      <form onSubmit={handleSubmit}>
        <label htmlFor="capture-description">Description</label>
        <input
          id="capture-description"
          name="description"
          type="text"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        <p data-testid="capture-description-hint">
          Required — one sentence is enough.
        </p>
        <input
          id="capture-resident-toggle"
          name="resident-toggle"
          type="checkbox"
          data-testid="capture-resident-toggle"
          checked={residentOpen}
          onChange={(event) => setResidentOpen(event.target.checked)}
        />
        <label htmlFor="capture-resident-toggle">Resident request?</label>
        {residentOpen === false ? null : (
          <div data-testid="capture-resident-fields">
            <label htmlFor="capture-unit">Unit number (optional)</label>
            <input
              id="capture-unit"
              name="unit"
              type="text"
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
            />
            <label htmlFor="capture-lumin-ref">Lumin reference (optional)</label>
            <input
              id="capture-lumin-ref"
              name="luminRef"
              type="text"
              value={luminRef}
              onChange={(event) => setLuminRef(event.target.value)}
            />
            <label htmlFor="capture-requester-name">
              Requester name (optional)
            </label>
            <input
              id="capture-requester-name"
              name="requesterName"
              type="text"
              value={requesterName}
              onChange={(event) => setRequesterName(event.target.value)}
            />
          </div>
        )}
        <button
          type="submit"
          data-testid="capture-submit"
          disabled={!descriptionFilled || submitting}
        >
          Capture task
        </button>
      </form>
      {error === null ? null : (
        <p role="alert" data-testid="capture-error">
          {error}
        </p>
      )}
    </section>
  );
}
