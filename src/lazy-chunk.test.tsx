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
