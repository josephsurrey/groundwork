import { expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import App from "./App";

it("renders the Groundwork app shell", () => {
  const html = renderToString(<App />);
  expect(html).toContain('data-testid="app-shell"');
  expect(html).toContain("Groundwork");
});
