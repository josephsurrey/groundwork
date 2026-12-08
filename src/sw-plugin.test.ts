import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CACHE_NAME_PLACEHOLDER,
  PRECACHE_URLS_PLACEHOLDER,
  SW_FILE_NAME,
  applyPrecachePlaceholders,
  assertAsyncChunksPrecached,
  buildPrecachePlan,
} from "../scripts/vite-plugin-sw";

// F-034: unit tests for the precache manifest planner and the placeholder
// rewriter that turns the bundled src/sw.ts entry into dist/sw.js. All
// assertions are on strings and plain data — no image or PDF file is read
// (text-only working agreement).

describe("buildPrecachePlan (F-034)", () => {
  const emitted = [
    { fileName: "index.html", content: "<!doctype html><title>Groundwork</title>" },
    { fileName: "assets/index-abc12345.js", content: "console.log(1)" },
    { fileName: "assets/index-def67890.css", content: "body{}" },
  ];
  const publicFiles = [
    { fileName: "manifest.webmanifest", content: '{"name":"Groundwork"}' },
  ];

  it("plans the shell document first, then hashed assets and public files — never sw.js or /index.html", () => {
    const plan = buildPrecachePlan(emitted, publicFiles);
    expect(plan.urls[0]).toBe("/");
    expect(plan.urls).toContain("/assets/index-abc12345.js");
    expect(plan.urls).toContain("/assets/index-def67890.css");
    expect(plan.urls).toContain("/manifest.webmanifest");
    expect(plan.urls).not.toContain("/index.html");
    expect(plan.urls).not.toContain(`/${SW_FILE_NAME}`);
    expect(plan.urls).toEqual([
      "/",
      "/assets/index-abc12345.js",
      "/assets/index-def67890.css",
      "/manifest.webmanifest",
    ]);
  });

  it("the cache name is a versioned groundwork-shell-<hash> that changes whenever precached content changes", () => {
    const plan = buildPrecachePlan(emitted, publicFiles);
    expect(plan.cacheName).toMatch(/^groundwork-shell-[0-9a-f]{12}$/);
    const rehashed = buildPrecachePlan(
      [...emitted.slice(0, 1), { fileName: "assets/index-abc12345.js", content: "console.log(2)" }, emitted[2]],
      publicFiles,
    );
    expect(rehashed.cacheName).not.toBe(plan.cacheName);
    // Same content twice → same name (idempotent builds).
    expect(buildPrecachePlan(emitted, publicFiles).cacheName).toBe(plan.cacheName);
  });

  it("hashes index.html content even though it is not precached under its own name", () => {
    const plan = buildPrecachePlan(emitted, publicFiles);
    const retitle = buildPrecachePlan(
      [{ ...emitted[0], content: "<!doctype html><title>Other</title>" }, emitted[1], emitted[2]],
      publicFiles,
    );
    expect(retitle.urls).toEqual(plan.urls);
    expect(retitle.cacheName).not.toBe(plan.cacheName);
  });
});

describe("applyPrecachePlaceholders (F-034)", () => {
  const plan = { cacheName: "groundwork-shell-test0001", urls: ["/", "/assets/a.js"] };

  it("rewrites exactly the two placeholder literals in the bundled chunk", () => {
    const swCode = `const CACHE_NAME=${JSON.stringify(CACHE_NAME_PLACEHOLDER)};const PRECACHE_URLS=${JSON.stringify([PRECACHE_URLS_PLACEHOLDER])};`;
    const out = applyPrecachePlaceholders(swCode, plan);
    expect(out).toContain('const CACHE_NAME="groundwork-shell-test0001";');
    expect(out).toContain('const PRECACHE_URLS=["/","/assets/a.js"];');
    expect(out).not.toContain(CACHE_NAME_PLACEHOLDER);
    expect(out).not.toContain(PRECACHE_URLS_PLACEHOLDER);
  });

  it("throws loudly when a placeholder is missing (a drifted entry must fail the build)", () => {
    expect(() => applyPrecachePlaceholders("const x = 1;", plan)).toThrow(
      /placeholder/,
    );
  });

  it("throws loudly when a placeholder occurs more than once", () => {
    const doubled = `${JSON.stringify(CACHE_NAME_PLACEHOLDER)} ${JSON.stringify(CACHE_NAME_PLACEHOLDER)}`;
    expect(() => applyPrecachePlaceholders(doubled, plan)).toThrow(
      /more than once/,
    );
  });

  it("the sw entry carries exactly one occurrence of each placeholder (build wiring guard)", () => {
    const swEntry = readFileSync("src/sw.ts", "utf8");
    expect(swEntry.split(CACHE_NAME_PLACEHOLDER).length - 1).toBe(1);
    expect(swEntry.split(PRECACHE_URLS_PLACEHOLDER).length - 1).toBe(1);
  });
});

// F-072 (PROP-46): the async map chunk must ride the precache manifest —
// offline hash-navigation to the map screen is served from it (§7.9), and a
// chunk missing from the manifest is exactly the silent M4 regression this
// feature must not introduce.
describe("assertAsyncChunksPrecached (F-072)", () => {
  const withAsyncChunk = [
    { fileName: "index.html", content: "<!doctype html><title>Groundwork</title>" },
    { fileName: "assets/main-abc12345.js", content: "console.log(1)" },
    { fileName: "assets/MapScreen-abc12345.js", content: "console.log(2)" },
  ];
  const plan = buildPrecachePlan(withAsyncChunk, []);

  it("passes when every async chunk is in the precache manifest", () => {
    expect(plan.urls).toContain("/assets/MapScreen-abc12345.js");
    expect(() =>
      assertAsyncChunksPrecached(plan, ["assets/MapScreen-abc12345.js"]),
    ).not.toThrow();
  });

  it("fails the build when an async chunk is missing from the manifest", () => {
    expect(() =>
      assertAsyncChunksPrecached(plan, [
        "assets/MapScreen-abc12345.js",
        "assets/Missing-def67890.js",
      ]),
    ).toThrow(/missing from the precache manifest/);
  });
});
