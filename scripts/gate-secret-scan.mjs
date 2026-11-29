// Secret-scan gate: fails if any tracked (non-gitignored) file contains a
// credential pattern. Exits non-zero with file + match details on a hit.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// \bsk- avoids false positives like "task-list" while still matching "sk-..." keys.
// The other patterns are shaped like real credentials so that docs quoting the
// pattern *names* (e.g. the M0 plan) don't false-positive.
const PATTERNS = [
  { name: "sk- (API key prefix)", regex: /\bsk-[A-Za-z0-9_-]{4,}/ },
  { name: "dahl_ (Dahl API key)", regex: /dahl_[A-Za-z0-9]{8,}/ },
  { name: "supabase_service_role", regex: /supabase[_-]service[_-]role/i },
  { name: "-----BEGIN PRIVATE KEY", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const SELF = "scripts/gate-secret-scan.mjs";

let files;
try {
  files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter(Boolean);
} catch (err) {
  console.error(`SECRET-SCAN-FAIL: could not list git files: ${err.message}`);
  process.exit(1);
}

const scannable = files.filter((f) => f !== SELF && path.basename(f) !== SELF);
const hits = [];

for (const file of scannable) {
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    continue; // unreadable/deleted since listing — not a secret hit
  }
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    for (const { name, regex } of PATTERNS) {
      if (regex.test(lines[i])) {
        hits.push({ file, line: i + 1, pattern: name });
      }
    }
  }
}

if (hits.length > 0) {
  console.error("SECRET-SCAN-FAIL: credential-like pattern(s) found in tracked files:");
  for (const { file, line, pattern } of hits) {
    console.error(`  ${file}:${line}  matched ${pattern}`);
  }
  console.error(`Scanned ${scannable.length} file(s). Remove the secret(s) or gitignore the file(s).`);
  process.exit(1);
}

console.log(`SECRET-SCAN: ok — ${scannable.length} file(s) scanned, no credential patterns found.`);
