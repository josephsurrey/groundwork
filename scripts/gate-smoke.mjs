// Smoke gate: proves the built app actually serves.
// 1. `pnpm build`  2. serve dist/ via `vite preview` on a free port
// 3. fetch /  4. require HTTP 200, the string "Groundwork", and the React
//    mount point  5. print SMOKE:{...} on its own line  6. kill the server.
// Exits non-zero if any check fails.
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import process from "node:process";

function fail(checks, message) {
  console.error(`SMOKE-FAIL: ${message}`);
  console.log(`SMOKE:${JSON.stringify({ ok: false, checks })}`);
  process.exit(1);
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
      const res = await fetch(url);
      if (res.ok) return res;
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

const checks = { build: false, httpStatus: null, hasGroundwork: false, hasMountPoint: false };

const buildCode = await run("pnpm", ["build"]);
if (buildCode !== 0) fail(checks, `pnpm build exited ${buildCode}`);
checks.build = true;

const port = await getFreePort();
const url = `http://127.0.0.1:${port}/`;
const preview = spawn(
  "cmd",
  ["/c", "pnpm", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  { stdio: "ignore" },
);

let res = null;
try {
  res = await waitForServer(url, 30_000);
  if (!res) fail(checks, `no HTTP response from ${url} within 30s`);

  checks.httpStatus = res.status;
  if (res.status !== 200) fail(checks, `expected HTTP 200, got ${res.status}`);

  const body = await res.text();
  checks.hasGroundwork = body.includes("Groundwork");
  checks.hasMountPoint = /id=["']root["']/.test(body);
  if (!checks.hasGroundwork) fail(checks, `served HTML does not contain "Groundwork"`);
  if (!checks.hasMountPoint) fail(checks, `served HTML is missing the React mount point (id="root")`);

  console.log(`SMOKE:${JSON.stringify({ ok: true, checks })}`);
} finally {
  killTree(preview.pid);
}

process.exit(0);
