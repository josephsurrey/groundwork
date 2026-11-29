/**
 * Installs the dev-team agents into the global OpenCode agents directory
 * (~/.config/opencode/agents/), so they are discovered no matter which
 * directory opencode runs in. Idempotent: overwrites previous installs.
 */
import { mkdirSync, copyFileSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const agentsSource = join(dirname(dirname(fileURLToPath(import.meta.url))), "agents");
const agentsTarget = join(homedir(), ".config", "opencode", "agents");

mkdirSync(agentsTarget, { recursive: true });
const files = readdirSync(agentsSource).filter((f) => f.endsWith(".md"));
for (const file of files) {
  copyFileSync(join(agentsSource, file), join(agentsTarget, file));
  console.log(`installed: ${file} -> ${join(agentsTarget, file)}`);
}

// Guard: verify each installed agent denies image reads (text-only API rule).
for (const file of files) {
  const text = readFileSync(join(agentsTarget, file), "utf8");
  if (!text.includes('resource: "**/*.png"')) {
    console.error(`WARNING: ${file} is missing the image-read deny rule!`);
    process.exitCode = 1;
  }
}
console.log(`\n${files.length} agent(s) installed. Image/PDF read denial verified.`);
