import { useEffect, useState } from "react";
import type { ComponentType, ReactNode } from "react";

/**
 * F-072 (PROP-46): renders a lazily-imported screen — the map seam's Leaflet
 * bundle moves off the critical path via dynamic import. While the chunk is
 * in flight the plain utilitarian loading state renders; on chunk-load
 * failure the app's existing error affordance renders (a role="alert"
 * paragraph, the CaptureScreen/BoardScreen pattern) plus a plain Retry
 * button that re-runs the import — never a white screen.
 *
 * A plain hook-based loader rather than React.lazy + Suspense: a failed
 * React.lazy import caches its rejection, so a retry click could not refetch
 * the chunk without remounting a fresh lazy component; the attempt counter
 * here re-runs the import() directly. The loaded component reaches JSX
 * through the `render` callback — a concrete component at the call site
 * type-checks where spreading an unconstrained generic P would not.
 */
export interface LazyChunkProps<P> {
  /** The dynamic import whose module the bundler must split into an async
   * chunk. Module-level and stable — the effect re-runs it per retry only. */
  load: () => Promise<{ default: ComponentType<P> }>;
  /** Renders the loaded screen component with its concrete props. */
  render: (Screen: ComponentType<P>) => ReactNode;
  /** Plain-text loading state rendered while the chunk is in flight. */
  loading: ReactNode;
  /** data-testid for the role="alert" paragraph on chunk-load failure. */
  errorTestid: string;
  /** The failure text inside that alert. */
  errorText: string;
}

export function LazyChunk<P>({
  load,
  render,
  loading,
  errorTestid,
  errorText,
}: LazyChunkProps<P>) {
  const [Screen, setScreen] = useState<ComponentType<P> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setScreen(null);
    setFailed(false);
    load().then(
      (module) => {
        if (active) setScreen(() => module.default);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [load, attempt]);

  if (Screen !== null) return <>{render(Screen)}</>;
  if (failed) {
    return (
      <>
        <p role="alert" data-testid={errorTestid}>
          {errorText}
        </p>
        <button
          type="button"
          data-testid={`${errorTestid}-retry`}
          onClick={() => setAttempt((current) => current + 1)}
        >
          Retry
        </button>
      </>
    );
  }
  return <>{loading}</>;
}
