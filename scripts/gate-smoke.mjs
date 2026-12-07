// Smoke gate: proves the built app actually serves.
// 1. `pnpm build`  2. serve dist/ via `vite preview` on a free port
// 3. fetch /  4. require HTTP 200, the string "Groundwork", and the React
//    mount point  5. print SMOKE:{...} on its own line  6. kill the server.
// Exits non-zero if any check fails. Failures throw a SmokeFailure so the
// try/finally kills the preview server before we print and exit.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";
import process from "node:process";

class SmokeFailure extends Error {}

function fail(message) {
  throw new SmokeFailure(message);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn("cmd", ["/c", command, ...args], { stdio: "inherit" });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
}

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return await fetch(url);
    } catch {
      // server not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

function killTree(pid) {
  // cmd /c wraps the real node process; kill the whole tree.
  spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
}

const checks = {
  build: false,
  httpStatus: null,
  hasGroundwork: false,
  hasMountPoint: false,
  initialJsLeafletFree: false,
  initialCssLeafletFree: false,
  asyncChunkPrecached: false,
  leafletInAsyncChunk: false,
};

/**
 * F-072 (PROP-46): bundle-split checks, asserted on built text only (the
 * "leaflet-" class-literal marker Leaflet's code carries; DOM/pixel-free).
 * The initial chunks are whatever index.html references; the SW precache
 * manifest is parsed from the bundled sw.js. The async map chunk must be in
 * that manifest (the M4 offline invariant — offline map navigation is served
 * from it, §7.9), and Leaflet must actually ride an async chunk rather than
 * the initial one (the measured critical-path win).
 */
function checkMapChunkSplit() {
  const html = readFileSync(join("dist", "index.html"), "utf8");
  const sw = readFileSync(join("dist", "sw.js"), "utf8");
  const manifestMatch = sw.match(/\["\/"[^\]]*\]/);
  if (!manifestMatch) fail("dist/sw.js carries no precache manifest array");
  const precacheUrls = JSON.parse(manifestMatch[0]);

  const initialJs = html.match(/<script[^>]*src="(\/assets\/[^"]+\.js)"/);
  if (!initialJs) fail("dist/index.html references no initial JS chunk");
  const initialCss = html.match(/<link[^>]*href="(\/assets\/[^"]+\.css)"/);
  if (!initialCss) fail("dist/index.html references no initial CSS chunk");

  const initialJsName = initialJs[1].slice(1);
  const initialCssName = initialCss[1].slice(1);
  checks.initialJsLeafletFree = !readFileSync(join("dist", initialJsName), "utf8").includes("leaflet-container");
  checks.initialCssLeafletFree = !readFileSync(join("dist", initialCssName), "utf8").includes("leaflet-container");

  // Async chunks = precached JS assets other than the initial one; Leaflet
  // must be in exactly that set, and every precached JS asset other than the
  // entry is by construction an async chunk here (single-entry app + sw).
  // "leaflet-container" is a string literal inside Leaflet's own code (its
  // container class) — the preload-dep file-name strings ("leaflet-<hash>.js")
  // the initial chunk carries do not match it.
  const precachedJs = precacheUrls.filter(
    (url) => url.startsWith("/assets/") && url.endsWith(".js"),
  );
  const asyncChunks = precachedJs.filter((url) => url !== initialJs[1]);
  checks.asyncChunkPrecached = asyncChunks.length > 0;
  checks.leafletInAsyncChunk = asyncChunks.some((url) =>
    readFileSync(join("dist", url.slice(1)), "utf8").includes("leaflet-container"),
  );
}

try {
  const buildCode = await run("pnpm", ["build"]);
  if (buildCode !== 0) fail(`pnpm build exited ${buildCode}`);
  checks.build = true;

  checkMapChunkSplit();
  if (!checks.initialJsLeafletFree) {
    fail("initial JS chunk still contains Leaflet — the map seam did not split off the critical path (F-072)");
  }
  if (!checks.initialCssLeafletFree) {
    fail("initial CSS chunk still contains Leaflet styles — the map seam did not split off the critical path (F-072)");
  }
  if (!checks.asyncChunkPrecached || !checks.leafletInAsyncChunk) {
    fail("the async map chunk is missing from the SW precache manifest — offline map navigation would fail (F-072, §7.9)");
  }

  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}/`;
  const preview = spawn(
    "cmd",
    ["/c", "pnpm", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { stdio: "ignore" },
  );

  try {
    const res = await waitForServer(url, 30_000);
    if (!res) fail(`no HTTP response from ${url} within 30s`);

    checks.httpStatus = res.status;
    if (res.status !== 200) fail(`expected HTTP 200, got ${res.status}`);

    const body = await res.text();
    checks.hasGroundwork = body.includes("Groundwork");
    checks.hasMountPoint = /id=["']root["']/.test(body);
    if (!checks.hasGroundwork) fail(`served HTML does not contain "Groundwork"`);
    if (!checks.hasMountPoint) fail(`served HTML is missing the React mount point (id="root")`);

    console.log(`SMOKE:${JSON.stringify({ ok: true, checks })}`);
  } finally {
    killTree(preview.pid);
  }
} catch (err) {
  if (err instanceof SmokeFailure) {
    console.error(`SMOKE-FAIL: ${err.message}`);
    console.log(`SMOKE:${JSON.stringify({ ok: false, checks })}`);
    process.exit(1);
  }
  throw err;
}

process.exit(0);
