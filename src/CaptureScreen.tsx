import { useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { data } from "./data";
import { TASK_PHOTO_MAX_COUNT } from "./data/task-validation";
import type {
  GroundworkNewTask,
  GroundworkNewTaskPhoto,
  GroundworkOffline,
  GroundworkTaskResident,
  GroundworkTasks,
} from "./data/types";
import { browserGeo, formatGeoFix, getCurrentFix } from "./geo";
import type { GeoFix, GeoReader } from "./geo";
import { browserCodec, compressPhoto } from "./photo";
import type { PhotoCodec, PhotoSize } from "./photo";
import SyncStatus from "./SyncStatus";
import {
  formatWaitingToSync,
  isUnresolvedOutboxRecord,
  OFFLINE_QUEUED_NOTICE,
} from "./sync-status";
import { formatLocationSummary } from "./task-summary";

interface CaptureScreenProps {
  /** Injectable for tests; defaults to the app's data layer. */
  tasks?: GroundworkTasks;
  /** Injectable for tests; defaults to the app's data layer. */
  offline?: GroundworkOffline;
  /** Injectable for tests; defaults to the real browser canvas codec. */
  photoCodec?: PhotoCodec;
  /** Injectable for tests; defaults to the real browser geolocation. */
  geo?: GeoReader;
}

/** One attached photo after compression, with its dimensions for the list. */
interface AttachedPhoto {
  photo: GroundworkNewTaskPhoto;
  size: PhotoSize;
}

/** What the confirmation shows after a successful submit (F-011). */
interface CaptureConfirmation {
  /** The persisted task's reference/id. */
  reference: string;
  photoCount: number;
  /** The location as the seam stored it (note text, or the "GPS" marker). */
  locationSummary: string;
  /** F-036: records waiting to sync at submit time; 0 (no sync line) when
   * the submit went out online. */
  waitingToSync: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Capture screen (F-008/F-009/F-010): text-first quick capture at
 * #/capture, reachable by any signed-in staff member (capture is staff-wide;
 * the PM gate stays accounts-only). The description is required and, per
 * §7.5, the photo is captured at creation too: 1–2 photos (§6 Volume row),
 * compressed on-device at file-select time (before the seam call), and the
 * submit button stays disabled until at least one photo is attached.
 * Location (F-010, M2's "GPS/free-pin" read as GPS auto-capture + manual
 * note — see the design doc Amendment record, 2026-11-30): a "Use my
 * location" button reads one fix into a visible text readout, a failure
 * shows guidance instead of blocking, and a freeform "Where is it?" note is
 * always available. GPS never gates submit — the flow stays sub-30s (§2).
 * Resident-request fields sit behind an explicit toggle, collapsed by
 * default (minimal-PII default, §7.7/§10.1); the requester's name is
 * optional per §7.7. The confirmation (F-011) is the persistence evidence:
 * after a successful submit it names the task's reference, the photo count,
 * and the location as the seam stored it, with a "Capture another" action
 * that keeps the form clean for the sub-30s repeat-capture loop (§2).
 */
export default function CaptureScreen({
  tasks = data.tasks,
  offline = data.offline,
  photoCodec = browserCodec(),
  geo = browserGeo(),
}: CaptureScreenProps) {
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState<AttachedPhoto[]>([]);
  const [locationNote, setLocationNote] = useState("");
  const [residentOpen, setResidentOpen] = useState(false);
  const [unit, setUnit] = useState("");
  const [luminRef, setLuminRef] = useState("");
  const [requesterName, setRequesterName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [geoFix, setGeoFix] = useState<GeoFix | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  // True while a GPS fix is being read; the button is unavailable so a
  // second read can never start mid-flight (mirrors the compressing gate).
  const [locating, setLocating] = useState(false);
  // gv-fix (F-010): each "Use my location" request is numbered; a resolution
  // is discarded if a later request started or the form was reset by a
  // submit — an in-flight fix must never populate the NEXT capture.
  const geoRequestRef = useRef(0);
  // F-011: the full confirmation — reference, photo count, location summary.
  const [confirmation, setConfirmation] = useState<CaptureConfirmation | null>(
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

  function handleUseLocation() {
    if (locating || submitting || compressing) return;
    setGeoError(null);
    setLocating(true);
    const requestId = ++geoRequestRef.current;
    void getCurrentFix(geo).then((result) => {
      if (geoRequestRef.current !== requestId) return; // superseded or reset
      setLocating(false);
      if (result.ok) {
        setGeoFix(result.fix);
        setGeoError(null);
      } else {
        // Failure is visible but non-blocking: the note field and submit
        // stay fully available (§2 — capture never waits on GPS).
        setGeoError(result.message);
      }
    });
  }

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

  /**
   * F-011: clears every field so the next capture starts clean — run after a
   * successful submit and again by "Capture another" (idempotent; it also
   * discards any fix still in flight so it can never repopulate the form).
   */
  function resetForm() {
    setPhotos([]);
    setDescription("");
    setLocationNote("");
    setUnit("");
    setLuminRef("");
    setRequesterName("");
    setResidentOpen(false);
    geoRequestRef.current += 1;
    setLocating(false);
    setGeoFix(null);
    setGeoError(null);
  }

  /** F-011: dismiss the confirmation; the form is already clean. */
  function handleCaptureAnother() {
    setConfirmation(null);
    resetForm();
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
      // Location (F-010): GPS fix and note may both exist — "gps" wins as the
      // more precise source and the note rides along. With neither, location
      // is omitted and the seam defaults it to { source: "none" } (F-008's
      // text-only path).
      const note = locationNote.trim();
      if (geoFix !== null) {
        const location: GroundworkNewTask["location"] = {
          source: "gps",
          lat: geoFix.lat,
          lon: geoFix.lon,
          accuracyM: geoFix.accuracyM,
        };
        if (note.length > 0) location.note = note;
        input.location = location;
      } else if (note.length > 0) {
        input.location = { source: "manual", note };
      }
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
        // confirmation — a refusal must never sit beside a success text, or
        // the screen reads as if the refused capture also landed.
        setConfirmation(null);
        setError(result.message);
      } else {
        // F-011: the confirmation is the persistence evidence — the task's
        // reference, the photo count, and the location as the seam stored
        // it. The form resets so the next capture starts clean.
        // F-036: a submit made while offline queued durably (F-033) — the
        // confirmation says so and counts everything still waiting.
        let waitingToSync = 0;
        if (!offline.connectivity.online) {
          const records = await offline.listRecords();
          waitingToSync = records.filter(isUnresolvedOutboxRecord).length;
        }
        setConfirmation({
          reference: result.task.id,
          photoCount: photos.length,
          locationSummary: formatLocationSummary(result.task.location),
          waitingToSync,
        });
        resetForm();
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
      {/* Pending-sync surface (F-036): the same panel as the home screen —
          offline submits here confirm with the queued wording below. */}
      <SyncStatus offline={offline} />
      {confirmation === null ? null : (
        <div role="status" data-testid="capture-confirmation">
          <p data-testid="capture-confirmation-text">
            Task captured. Reference {confirmation.reference}.{" "}
            {confirmation.photoCount}{" "}
            {confirmation.photoCount === 1 ? "photo" : "photos"} attached.
          </p>
          <p data-testid="capture-confirmation-location">
            Location: {confirmation.locationSummary}.
          </p>
          {confirmation.waitingToSync === 0 ? null : (
            <p data-testid="capture-confirmation-sync">
              {OFFLINE_QUEUED_NOTICE}{" "}
              {formatWaitingToSync(confirmation.waitingToSync)}.
            </p>
          )}
          <button
            type="button"
            onClick={handleCaptureAnother}
            data-testid="capture-another"
          >
            Capture another
          </button>
        </div>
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
        <label htmlFor="capture-location-note">
          Where is it? e.g. Villa 12 back gate
        </label>
        <input
          id="capture-location-note"
          name="locationNote"
          type="text"
          value={locationNote}
          onChange={(event) => setLocationNote(event.target.value)}
          data-testid="capture-location-note"
        />
        <button
          type="button"
          onClick={handleUseLocation}
          disabled={locating || submitting || compressing}
          data-testid="capture-geo-button"
        >
          {locating ? "Finding your location…" : "Use my location"}
        </button>
        {geoFix === null ? null : (
          <p role="status" data-testid="capture-geo-readout">
            {formatGeoFix(geoFix)}
          </p>
        )}
        {geoError === null ? null : (
          <p role="status" data-testid="capture-geo-error">
            {geoError}
          </p>
        )}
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
