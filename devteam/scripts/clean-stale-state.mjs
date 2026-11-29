// One-shot cleanup: the 402 quota-exhaustion errors were misclassified as
// "unknown" by the old classifier, which produced a stale failStreak/park.
// Remove them so the new quota-aware ladder starts clean.
import { readFileSync, writeFileSync } from "node:fs";
const p = new URL("../state/state.json", import.meta.url);
const s = JSON.parse(readFileSync(p, "utf8"));
delete s.failStreak;
delete s.parkUntil;
s.halted = null;
writeFileSync(p, JSON.stringify(s, null, 2));
console.log("state cleaned — stale unknown-class streak/park from the misclassified 402s removed");
