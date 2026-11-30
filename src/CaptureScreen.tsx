import { useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { data } from "./data";
import { TASK_PHOTO_MAX_COUNT } from "./data/task-validation";
import type {
  GroundworkNewTask,
  GroundworkNewTaskPhoto,
  GroundworkTaskResident,
  GroundworkTasks,
} from "./data/types";
import { browserCodec, compressPhoto } from "./photo";
import type { PhotoCodec, PhotoSize } from "./photo";

interface CaptureScreenProps {
  /** Injectable for tests; defaults to the app's data layer. */
  tasks?: GroundworkTasks;
  /** Injectable for tests; defaults to the real browser canvas codec. */
  photoCodec?: PhotoCodec;
}

/** One attached photo after compression, with its dimensions for the list. */
interface AttachedPhoto {
  photo: GroundworkNewTaskPhoto;
  size: PhotoSize;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Capture screen (F-008/F-009): text-first quick capture at #/capture,
 * reachable by any signed-in staff member (capture is staff-wide; the PM gate
 * stays accounts-only). The description is required and, per §7.5, the photo
 * is captured at creation too: 1–2 photos (§6 Volume row), compressed
 * on-device at file-select time (before the seam call), and the submit button
 * stays disabled until at least one photo is attached. Resident-request
 * fields sit behind an explicit toggle, collapsed by default (minimal-PII
 * default, §7.7/§10.1); the requester's name is optional per §7.7. GPS
 * (F-010) and the confirmation details (F-011) arrive later — the
 * confirmation here is a deliberate placeholder.
 */
export default function CaptureScreen({
  tasks = data.tasks,
  photoCodec = browserCodec(),
}: CaptureScreenProps) {
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState<AttachedPhoto[]>([]);
  const [residentOpen, setResidentOpen] = useState(false);
  const [unit, setUnit] = useState("");
  const [luminRef, setLuminRef] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [capturedPhotoCount, setCapturedPhotoCount] = useState<number | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  // gv-tester fix (F-009, 2026-11-30): true while a picked photo is being
  // read + compressed. Submit and the file input stay unavailable so a
  // submit can never snapshot a partial photo set (the reset would silently
  // drop a still-compressing pick) and no pick can start mid-flight.
  const [compressing, setCompressing] = useState(false);

  const descriptionFilled = description.trim().length > 0;
  const photoSlots = TASK_PHOTO_MAX_COUNT - photos.length;

  async function handlePhotoChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    // Clear the picker so re-selecting the same file fires a change again.
    event.target.value = "";
    setError(null);
    if (files.length > photoSlots) {
      setError(`Attach at most ${TASK_PHOTO_MAX_COUNT} photos`);
    }
    const accepted = files.slice(0, Math.max(0, photoSlots));
    if (accepted.length === 0) return;
    setCompressing(true);
    try {
      for (const file of accepted) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        // Compress here, before submit — the seam only ever sees JPEG bytes.
        const result = await compressPhoto(
          { bytes, filename: file.name, mime: file.type },
          photoCodec,
        );
        if (!result.ok) {
          setError(result.message);
          continue;
        }
        setPhotos((current) => [
          ...current,
          { photo: result.photo, size: result.size },
        ]);
      }
    } finally {
      setCompressing(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || compressing || !descriptionFilled || photos.length === 0) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const input: GroundworkNewTask = {
        description: description.trim(),
        photos: photos.map((entry) => entry.photo),
      };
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
        setCapturedPhotoCount(null);
        setError(result.message);
      } else {
        // The confirmation names the photo count (F-009); the photos are
        // cleared with the rest of the form so the next capture starts clean.
        setCapturedPhotoCount(photos.length);
        setPhotos([]);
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
      {capturedPhotoCount === null ? null : (
        <p role="status" data-testid="capture-confirmation">
          Task captured. {capturedPhotoCount}{" "}
          {capturedPhotoCount === 1 ? "photo" : "photos"} attached.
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
        <label htmlFor="capture-photo">Photo</label>
        <input
          id="capture-photo"
          name="photo"
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          disabled={submitting || compressing}
          data-testid="capture-photo-input"
          onChange={handlePhotoChange}
        />
        <p data-testid="capture-photo-hint">
          {photos.length === 0
            ? "Add a photo to submit."
            : `Attached ${photos.length} of ${TASK_PHOTO_MAX_COUNT}.`}
        </p>
        {photos.length === 0 ? null : (
          <ul data-testid="capture-photo-list">
            {photos.map((entry, index) => (
              <li key={`${entry.photo.filename}-${index}`} data-testid="capture-photo-item">
                {entry.photo.filename} — {formatBytes(entry.photo.bytes.length)} —{" "}
                {entry.size.width}×{entry.size.height}
              </li>
            ))}
          </ul>
        )}
        <button
          type="submit"
          data-testid="capture-submit"
          disabled={
            !descriptionFilled || photos.length === 0 || submitting || compressing
          }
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
