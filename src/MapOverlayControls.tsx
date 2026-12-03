import type { ChangeEvent } from "react";
import type {
  GroundworkMapOverlay,
  GroundworkOverlayBounds,
} from "./data/types";
import { OVERLAY_MIME_ALLOWLIST } from "./data/types";
import { growBounds, shrinkBounds } from "./map-overlay";

/**
 * PM-only overlay controls (F-047 deliverables 1/2/3/4): upload the
 * marked-up map image, the opacity slider, the visibility toggle, trace
 * mode, and the plain repositioning step. Rendered ONLY for the property
 * manager — a non-PM sees the overlay itself (the map canvas + the info
 * line the parent renders) but none of these controls (AC 4). Every state
 * is DOM/a11y-assertable: the file input's accept attribute, the slider's
 * aria-valuenow, aria-pressed on the toggles.
 */
export interface MapOverlayControlsProps {
  overlay: GroundworkMapOverlay | null;
  /** Whether the overlay is rendered at tracing opacity (deliverable 3). */
  traceMode: boolean;
  busy: boolean;
  /** Callbacks run the seam calls in the parent (the screen owns the map
   * ref and the error/confirmation surfaces). */
  onUpload(file: File): void;
  onOpacity(opacity: number): void;
  onVisible(visible: boolean): void;
  onTrace(next: boolean): void;
  onBounds(bounds: GroundworkOverlayBounds): void;
  /** Reads the current map view for "center on current view". */
  readView(): GroundworkOverlayBounds | null;
}

export default function MapOverlayControls({
  overlay,
  traceMode,
  busy,
  onUpload,
  onOpacity,
  onVisible,
  onTrace,
  onBounds,
  readView,
}: MapOverlayControlsProps) {
  const percent =
    overlay === null
      ? Math.round(0.7 * 100)
      : Math.round(overlay.opacity * 100);

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // The input is reset so re-selecting the same file re-fires change.
    event.target.value = "";
    if (file === undefined) return;
    onUpload(file);
  }

  function handleCenterOnView() {
    const view = readView();
    if (view !== null) onBounds(view);
  }

  return (
    <fieldset data-testid="overlay-controls">
      <legend>Map overlay</legend>
      <p>
        <label htmlFor="overlay-file-input">Upload map image</label>
        <input
          id="overlay-file-input"
          data-testid="overlay-file-input"
          type="file"
          accept={OVERLAY_MIME_ALLOWLIST.join(",")}
          onChange={handleFileChange}
          disabled={busy}
        />
      </p>
      {overlay !== null ? (
        <>
          <p>
            <label htmlFor="overlay-opacity-input">Opacity</label>
            <input
              id="overlay-opacity-input"
              data-testid="overlay-opacity-input"
              type="range"
              min={0}
              max={100}
              step={5}
              value={percent}
              aria-valuenow={percent}
              onChange={(event) => onOpacity(Number(event.target.value) / 100)}
              disabled={busy}
            />
            <span data-testid="overlay-opacity-value">{percent}%</span>
          </p>
          <p>
            <label>
              <input
                type="checkbox"
                data-testid="overlay-visible-toggle"
                checked={overlay.visible}
                onChange={(event) => onVisible(event.target.checked)}
                disabled={busy}
              />{" "}
              Show overlay
            </label>
            <button
              type="button"
              data-testid="overlay-trace-toggle"
              aria-pressed={traceMode}
              onClick={() => onTrace(!traceMode)}
              disabled={busy}
            >
              Trace mode
            </button>
          </p>
          <p data-testid="overlay-position-controls">
            <button
              type="button"
              data-testid="overlay-center-view"
              onClick={handleCenterOnView}
              disabled={busy}
            >
              Center overlay on view
            </button>
            <button
              type="button"
              data-testid="overlay-grow"
              onClick={() => onBounds(growBounds(overlay.bounds))}
              disabled={busy}
            >
              Overlay bigger
            </button>
            <button
              type="button"
              data-testid="overlay-shrink"
              onClick={() => onBounds(shrinkBounds(overlay.bounds))}
              disabled={busy}
            >
              Overlay smaller
            </button>
          </p>
        </>
      ) : null}
    </fieldset>
  );
}
