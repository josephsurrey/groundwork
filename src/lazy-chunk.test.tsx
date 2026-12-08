// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LazyChunk } from "./lazy-chunk";
import type { ComponentType } from "react";

// F-072 (PROP-46): the lazy-chunk loader that moves the map seam off the
// critical path. The suite pins the three render states — plain loading
// text while the chunk is in flight, the screen once it resolves (rendered
// through the callback), and the app's role="alert" error affordance with a
// working Retry on chunk-load failure (never a white screen).

afterEach(() => {
  cleanup();
});

function FakeScreen({ label }: { label: string }) {
  return <p data-testid="lazy-screen">{label}</p>;
}

type Load = () => Promise<{ default: ComponentType<{ label: string }> }>;

function renderLazy(load: Load) {
  render(
    <LazyChunk
      load={load}
      render={(Screen) => <Screen label="Zone park" />}
      loading={<p data-testid="lazy-loading">Loading map…</p>}
      errorTestid="lazy-error"
      errorText="The map could not be loaded."
    />,
  );
}

it("renders the loading state, then the screen once the chunk resolves", async () => {
  let resolve!: (module: { default: ComponentType<{ label: string }> }) => void;
  const load: Load = () => new Promise((res) => (resolve = res));
  renderLazy(load);
  expect(screen.getByTestId("lazy-loading").textContent).toBe("Loading map…");
  expect(screen.queryByTestId("lazy-screen")).toBeNull();

  resolve({ default: FakeScreen });
  expect(await screen.findByTestId("lazy-screen")).toBeDefined();
  expect(screen.getByTestId("lazy-screen").textContent).toBe("Zone park");
  expect(screen.queryByTestId("lazy-loading")).toBeNull();
});

it("renders the role=alert affordance (not a white screen) when the chunk fails to load", async () => {
  const load: Load = vi.fn(() => Promise.reject(new Error("chunk 404")));
  renderLazy(load);
  const alert = await screen.findByRole("alert");
  expect(alert.getAttribute("data-testid")).toBe("lazy-error");
  expect(alert.textContent).toBe("The map could not be loaded.");
  expect(screen.queryByTestId("lazy-screen")).toBeNull();
});

// gv-tester additions (F-072): two adversarial pins beyond the builder's
// three render states — (1) Retry is not one-shot: a retry that fails AGAIN
// returns to the alert affordance (no stuck loading, no white screen) and a
// later retry still recovers, and while a retry is in flight the loading
// state replaces the alert; (2) the documented stable-identity contract — a
// re-render with the SAME load function must not re-fetch (a caller passing
// an inline loader would otherwise churn the network on every render; App
// and CaptureScreen both pass module-level loaders to honor this).

it("a retry that fails again re-arms the alert; a later retry still recovers; the loading state shows while a retry is in flight", async () => {
  const resolves: Array<
    (module: { default: ComponentType<{ label: string }> }) => void
  > = [];
  const rejects: Array<(error: Error) => void> = [];
  const load: Load = vi.fn(
    () =>
      new Promise<{ default: ComponentType<{ label: string }> }>((res, rej) => {
        resolves.push(res);
        rejects.push(rej);
      }),
  );
  renderLazy(load);

  rejects[0](new Error("chunk 404"));
  await screen.findByRole("alert");
  expect(load).toHaveBeenCalledTimes(1);

  (screen.getByTestId("lazy-error-retry") as HTMLButtonElement).click();
  // While the second attempt is in flight the plain loading state replaces
  // the alert (failed resets before the outcome lands) — never a stuck
  // error UI, never a white screen. Race-free: the gated promise stays
  // pending until rejects[1] fires below.
  expect(await screen.findByTestId("lazy-loading")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();

  rejects[1](new Error("still 404"));
  await screen.findByRole("alert");
  expect(load).toHaveBeenCalledTimes(2);

  (screen.getByTestId("lazy-error-retry") as HTMLButtonElement).click();
  expect(await screen.findByTestId("lazy-loading")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  resolves[2]({ default: FakeScreen });
  expect(await screen.findByTestId("lazy-screen")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("a re-render with the same load identity does not re-fetch (module-level loaders stay single-flight)", async () => {
  let resolve!: (module: { default: ComponentType<{ label: string }> }) => void;
  const load: Load = vi.fn(
    () =>
      new Promise<{ default: ComponentType<{ label: string }> }>(
        (res) => (resolve = res),
      ),
  );
  const { rerender } = render(
    <LazyChunk
      load={load}
      render={(Screen) => <Screen label="first" />}
      loading={<p data-testid="lazy-loading">Loading map…</p>}
      errorTestid="lazy-error"
      errorText="The map could not be loaded."
    />,
  );
  rerender(
    <LazyChunk
      load={load}
      render={(Screen) => <Screen label="second" />}
      loading={<p data-testid="lazy-loading">Loading map…</p>}
      errorTestid="lazy-error"
      errorText="The map could not be loaded."
    />,
  );
  resolve({ default: FakeScreen });
  await screen.findByTestId("lazy-screen");
  expect(load).toHaveBeenCalledTimes(1);
});

it("Retry re-runs the failed import and renders the screen when it then succeeds", async () => {
  const load: Load = vi
    .fn<Load>()
    .mockRejectedValueOnce(new Error("chunk 404"))
    .mockResolvedValue({ default: FakeScreen });
  renderLazy(load);
  await screen.findByRole("alert");
  expect(load).toHaveBeenCalledTimes(1);

  (screen.getByTestId("lazy-error-retry") as HTMLButtonElement).click();
  expect(await screen.findByTestId("lazy-screen")).toBeDefined();
  expect(screen.getByTestId("lazy-screen").textContent).toBe("Zone park");
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});
