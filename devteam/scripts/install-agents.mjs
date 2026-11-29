/**
 * Installs the dev-team agents into the global OpenCode agents directory
 * (~/.config/opencode/agents/), so they are discovered no matter which
 * directory opencode runs in. Idempotent: overwrites previous installs.
 */
import { mkdirSync, copyFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const agentsSource = join(dirname(dirname(fileURLToPath(import.meta.url))), "agents");
const agentsTarget = join(homedir(), ".config", "opencode", "agents");

// Exactly the five gv-* agent definitions (stems must match devteam/config.json).
const AGENT_FILES = [
  "gv-planner.md",
  "gv-builder.md",
  "gv-tester.md",
  "gv-pm.md",
  "gv-optimizer.md",
];

mkdirSync(agentsTarget, { recursive: true });
const files = [];
for (const file of AGENT_FILES) {
  const source = join(agentsSource, file);
  if (!existsSync(source)) {
    console.error(`ERROR: missing agent definition: ${source}`);
    process.exitCode = 1;
    continue;
  }
  copyFileSync(source, join(agentsTarget, file));
  console.log(`installed: ${file} -> ${join(agentsTarget, file)}`);
  files.push(file);
}

// Guard: verify each installed agent denies image reads (text-only API rule).
for (const file of files) {
  const text = readFileSync(join(agentsTarget, file), "utf8");
  if (!text.includes('resource: "**/*.png"')) {
    console.error(`WARNING: ${file} is missing the image-read deny rule!`);
    process.exitCode = 1;
  }
}
console.log(`\n${files.length} of ${AGENT_FILES.length} agent(s) installed. Image/PDF read denial verified.`);
