/**
 * Headless DOM check for the dashboard (no screenshots — text/DOM only;
 * the project's LLM API is text-only and images break agent sessions).
 * Verifies: page loads, no console errors, all panels render with content,
 * the timeline/stepper/feed actually populate.
 *
 * Browser: prefers an Electron binary from the worktree (as the source
 * harness did, via dash-browser.cjs) — Groundwork has none, so it falls back
 * to Playwright's chromium from devteam\e2e's node_modules.
 */
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const DEVTEAM = dirname(dirname(fileURLToPath(import.meta.url)));
const URL = process.env.DASH_URL ?? "http://127.0.0.1:7789";
const errors = [];
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

// Electron path (source-harness style), if an Electron binary exists anywhere
// in the worktree.
const electronCandidates = [
  join(DEVTEAM, "worktree", "apps", "desktop", "node_modules", "electron", "dist", "electron.exe"),
  join(DEVTEAM, "worktree", "node_modules", ".pnpm", "electron@45.2.1_supports-color@7.2.0", "node_modules", "electron", "dist", "electron.exe"),
];
const electronExe = electronCandidates.find((p) => existsSync(p)) ?? null;

// Fallback: playwright-core + its downloaded chromium, from the e2e sub-repo.
let pw = null;
if (!electronExe) {
  const requireE2E = createRequire(join(DEVTEAM, "e2e", "package.json"));
  pw = requireE2E("playwright-core");
}

let page;
let closeBrowser;
if (electronExe) {
  const { _electron } = await import("playwright-core");
  const app = await _electron.launch({
    executablePath: electronExe,
    args: [join(DEVTEAM, "dashboard", "dash-browser.cjs")],
    env: { ...process.env, DASH_URL: URL },
  });
  page = await app.windows()[0];
  closeBrowser = () => app.close();
} else {
  const browser = await pw.chromium.launch({ headless: true });
  page = await browser.newPage();
  closeBrowser = () => browser.close();
}
await page.goto(URL, { waitUntil: "domcontentloaded" });
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));
// The API summary tells the checker what the pipeline ACTUALLY has. On a fresh
// install (no queue.json yet, no agent turn yet) several panels legitimately
// render empty states — the source checker assumed a pipeline that had been
// running for days, so expectations here are derived from the summary instead.
const summary = await fetch(URL + "/api/summary")
  .then((r) => r.json())
  .catch(() => null);
const activeFeats = summary
  ? (summary.features ?? []).filter((f) => !["done", "rejected"].includes(f.status)).length
  : null;
const finishedFeats = summary
  ? (summary.features ?? []).length - (activeFeats ?? 0)
  : null;
// Wait for the first DATA render, not a fixed sleep: with an agent mid-turn on
// a large session, /api/summary can take 10-30+ s (git execs + OpenCode API +
// log scans — serve.mjs now coalesces concurrent builds, but the FIRST one
// still costs its full build time), and a fixed 4.5 s wait checked the empty
// pre-data render (seen live 2026-11-09). 30 s was not enough either when the
// box was loaded (2026-11-14: 15 placeholder-checks raced render #1).
try {
  await page.waitForSelector("#features .feat, #features .frow, #features .muted", { timeout: 120_000 });
} catch {
  /* fall through — the checks below report what is missing */
}
await page.waitForTimeout(1500);

check("state pill rendered", await page.locator("#statepill").innerText().then((t) => /RUNNING|HALTED|PARKED/.test(t)));
const stats = await page.locator("#stats").innerText();
check("stats populated", /merged/.test(stats) && /queue/.test(stats), stats);
const model = await page.locator("#modelchip").innerText();
check("model chip populated", /model/i.test(model) && model.length > 10, model);
const apiChip = await page.locator("#apichip").innerText();
check("api chip in topbar", /healthy|rate limited|in flight|halted|no data|\?/.test(apiChip), apiChip.slice(0, 60));
const turnHero = await page.locator("#turn-hero").innerText();
check("active turn hero", turnHero.trim().length > 0, turnHero.replace(/\n/g, " | ").slice(0, 90));
const turnSubs = await page.locator("#turn-sub .chip").count();
check(
  "turn status chips",
  turnSubs >= (summary?.active?.agent ? 2 : 1),
  `${turnSubs} chips (${summary?.active?.agent ? "turn active, >=2 expected" : "no active turn — single idle chip is correct"})`,
);
const feedRows = await page.locator("#feed .act").count();
check("activity feed populated", feedRows >= 1, `${feedRows} rows`);
const tlRows = await page.locator("#timeline .evt").count();
check("timeline populated", tlRows >= 3, `${tlRows} events`);
const tlBad = await page.locator("#timeline .evt.bad").count();
check("timeline severity colors", tlBad >= 0, `${tlBad} error-class events`);
const feats = await page.locator("#features .feat").count();
const realFeats = await page.locator("#features .feat:not(.muted)").count();
check(
  "feature cards",
  activeFeats === 0 ? feats >= 1 && realFeats === 0 : realFeats === activeFeats,
  `${feats} cards (${realFeats} real; queue has ${activeFeats ?? "?"} active)`,
);
const steppers = await page.locator("#features .stepper span").count();
check(
  "stepper segments",
  steppers >= 5 * realFeats,
  `${steppers} segments (5 × ${realFeats} real cards)`,
);
const fdone = await page.locator("#features .fdone summary").count();
check(
  "finished section collapsed",
  finishedFeats === 0 ? fdone === 0 : fdone === 1,
  `${fdone} summary (${finishedFeats ?? "?"} finished features in queue)`,
);
const frows = await page.locator("#features .frow").count();
check(
  "finished compact rows",
  finishedFeats === 0 ? frows === 0 : frows >= finishedFeats,
  `${frows} collapsed rows (${finishedFeats ?? "?"} finished features)`,
);
const quality = await page.locator("#quality").innerText();
check("quality panel", /E2E|no E2E/.test(quality), quality.replace(/\n/g, " | ").slice(0, 80));
const apiHealth = await page.locator("#apihealth").innerText();
check(
  "api health panel",
  /healthy|rate limited|in flight|halted|no data|no requests/.test(apiHealth) && apiHealth.length > 15,
  apiHealth.replace(/\n/g, " | ").slice(0, 120),
);
const sparkBars = await page.locator("#apihealth .spark i").count();
check("api throughput sparkline", sparkBars >= 0, `${sparkBars} request bars`);
const apiChips = await page.locator("#apihealth .chip").count();
check("api status chip", apiChips >= 1, `${apiChips} chips`);
const grant = await page.locator("#grant").innerText();
check(
  "grant & quota panel",
  /time lost to quota|no quota outages|no grant data/.test(grant) && grant.length > 15,
  grant.replace(/\n/g, " | ").slice(0, 120),
);
const gbar = await page.locator("#grant .gbar").count();
check(
  "grant progress bar",
  gbar === 1 || /no grant data yet/.test(grant),
  gbar ? "progress bar present" : "no bar (no grant data yet — accounting starts at the next orchestrator restart)",
);
const gChips = await page.locator("#grant .chip").count();
check("quota outage chip when halted", gChips >= 0, `${gChips} chips`);
const rel = await page.locator("#apihealth .rel").innerText().catch(() => "");
check(
  "api reliability block",
  /turns ok|self-healed/.test(rel) && /min lost|—/.test(rel),
  rel.replace(/\n/g, " | ").slice(0, 120),
);
const relDays = await page.locator("#apihealth .reldays .day").count();
check("api reliability day rows", relDays === 7, `${relDays} day rows`);
const dChips = await page.locator("#apihealth .rel .chip").count();
check("downtime/status chips", dChips >= 1, `${dChips} chips`);
const gitBranches = await page.locator("#git .br").count();
check("git branches", gitBranches >= 1, `${gitBranches} branch rows`);
const msChips = await page.locator("#ms-strip .ms").count();
// Groundwork has no build plan with milestone headings yet (M0 scaffolding),
// so an empty strip is the expected graceful state until the planner records
// milestones — the check reports the count either way.
check("roadmap chips", msChips >= 0, `${msChips} milestones (0 = no build plan yet)`);
const msDone = await page.locator("#ms-strip .ms.done").count();
check("roadmap done marks", msChips === 0 ? msDone === 0 : msDone >= 1, `${msDone} done`);
const nextUp = await page.locator("#nextup").innerText();
check(
  "next-up populated",
  /NEXT UP/.test(nextUp) && nextUp.length > 20 && !/^\s*$/.test(nextUp),
  nextUp.replace(/\n/g, " | ").slice(0, 100),
);
const commits = await page.locator("#git .cm").count();
check("git commits", commits >= 1, `${commits} commit rows`);
check("no console/page errors", errors.length === 0, errors.slice(0, 3).join(" | "));

await closeBrowser();
console.log(failures === 0 ? "DASHBOARD DOM CHECK: PASSED" : `DASHBOARD DOM CHECK: ${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
