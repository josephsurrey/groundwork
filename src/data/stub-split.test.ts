import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-059 verification pins (PROP-39): the stub provider seam split.
// src/data/stub.ts (1,056 lines pre-split) was split along the identity/auth
// and task seams into stub-auth.ts + stub-tasks.ts, src/data/stub.test.ts was
// emptied by the mirrored test split (every suite moved with its domain), and
// F-041's dated eslint-disable max-lines allowance on stub.ts was lifted.
// These pins close the holes the pre-existing guards leave open:
//
//  * eslint's max-lines rule and split-guard's <=700 walk both EXEMPT test
//    files, so a re-created src/data/stub.test.ts would escape every budget
//    walk (F-059 AC 1 covers it; the file is deleted, so the AC holds
//    vacuously — pinned here so it stays that way or re-enters budget);
//  * a re-added `eslint-disable max-lines` comment would silence the eslint
//    guard (and split-guard accepts a dated allowance by design), so the
//    zero-active-directive invariant across non-test src modules is pinned
//    here (F-059 AC 2: the F-041 allowance is lifted, not relocated).
//
// All assertions are on file text and directory listings — no image or PDF
// file is read by these tests (text-only working agreement).

/** Every *.ts(x) file under src/**, forward-slash relative (non-test only). */
function walkNonTestSrcFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(child);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        found.push(child);
      }
    }
  };
  walk("src");
  return found.sort().filter((f) => !/\.test\.(ts|tsx)$/.test(f));
}

describe("stub provider seam split invariants (F-059, PROP-39)", () => {
  it("src/data/stub.test.ts stays deleted (or, if re-created, within the 700-line budget) — F-059 AC 1", () => {
    // The mirrored test split moved every suite with its domain (stub-auth,
    // stub-tasks, stub-task-lifecycle), so stub.test.ts was deleted rather
    // than trimmed (flagged in the F-059 build report, deviation 1). The
    // eslint max-lines guard and split-guard's walk both exempt test files,
    // so a re-created stub.test.ts would escape every budget — pinned here.
    if (!existsSync("src/data/stub.test.ts")) return;
    const lines = readFileSync("src/data/stub.test.ts", "utf8").split("\n")
      .length;
    expect(
      lines,
      `src/data/stub.test.ts was re-created with ${lines} lines; keep it <= 700 (F-059 AC 1) or re-open the split`,
    ).toBeLessThanOrEqual(700);
  });

  it("no non-test src module carries an active eslint-disable max-lines directive — the F-041 stub.ts allowance is lifted (F-059 AC 2)", () => {
    // split-guard deliberately ACCEPTS a dated allowance (the escape hatch
    // F-041 created), so a re-added disable comment would pass both eslint
    // and split-guard. F-059 lifted the tree's only allowance; zero active
    // directives across non-test src modules is the invariant from here on.
    const directivePatterns = [
      // Block-comment form: `/* eslint-disable max-lines ... */` or a ` * `
      // continuation line inside a block comment.
      /\*\s*eslint-disable\s+max-lines/,
      // Line-comment form: `// eslint-disable max-lines ...`.
      /(^|\n)[ \t]*\/\/\s*eslint-disable\s+max-lines/,
    ];
    const offenders = walkNonTestSrcFiles().filter((file) => {
      const source = readFileSync(file, "utf8");
      return directivePatterns.some((pattern) => pattern.test(source));
    });
    expect(
      offenders,
      "an eslint-disable max-lines directive returned to src/**; lift it (split the file) instead of allowing it",
    ).toEqual([]);
  });
});
