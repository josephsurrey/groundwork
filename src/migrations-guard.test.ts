import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-035 rework guard (tester MAJOR-1): the sync backend uploads queued
// photos with { upsert: true } (supabase.ts), and Supabase storage RLS
// checks an upsert that overwrites an existing object as an UPDATE — so the
// shipped migrations must grant INSERT, SELECT, and UPDATE on
// storage.objects for the task-photos bucket. 0001 shipped only the
// insert/select pair, so a retried record's re-upload (the deterministic
// path already holds the object after a partial apply) was refused (403)
// on a real project and the record poisoned — a production-path defect no
// mock can see (the stateful mock accepts every upload). This guard pins
// the policy set against the migration files, plus the client-minted id
// keys the flush's dedupe contract relies on (AC5: additive-only, no
// migration needed). If either side drifts, the suite fails instead of the
// retry path silently rotting.
//
// All assertions are on file text (text-only working agreement). The guard
// does NOT touch a live database — applying migrations to the deployed
// project is the gated deploy pipeline's job (§7.13), never an agent's.

const repoRoot = new URL("../", import.meta.url);
const migrationsDir = new URL("supabase/migrations/", repoRoot);

/** The concatenated text of every shipped migration, in name order. */
function migrationSql(): string {
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => readFileSync(new URL(name, migrationsDir), "utf8"))
    .join("\n");
}

const supabaseTs = (): string =>
  readFileSync(new URL("src/data/supabase.ts", repoRoot), "utf8");

describe("storage policy guard (F-035 rework, MAJOR-1)", () => {
  it("grants insert, select, and update on storage.objects for task-photos", () => {
    const sql = migrationSql();
    // Each policy statement is matched from its `create policy` header to
    // the first bucket-scoped predicate after it (lazy match stays inside
    // the policy it started in).
    expect(sql).toMatch(
      /create policy "[^"]+"\s+on storage\.objects for insert[\s\S]*?with check \(bucket_id = 'task-photos'\);/,
    );
    expect(sql).toMatch(
      /create policy "[^"]+"\s+on storage\.objects for select[\s\S]*?using \(bucket_id = 'task-photos'\);/,
    );
    expect(sql).toMatch(
      /create policy "[^"]+"\s+on storage\.objects for update[\s\S]*?using \(bucket_id = 'task-photos'\)\s+with check \(bucket_id = 'task-photos'\);/,
    );
    // Still no delete policy anywhere (§7.17 correct-forward).
    expect(sql).not.toMatch(/on storage\.objects for delete/);
  });

  it("the flush's photo upload keeps using upsert (the policy's reason)", () => {
    // The update policy exists because the upload overwrites deterministic
    // paths; if the upsert flag goes, the pairing should be revisited.
    expect(supabaseTs()).toMatch(/\.upload\([^)]*upsert: true/s);
  });

  it("keeps the client-minted id keys the dedupe contract relies on (AC5)", () => {
    const sql = migrationSql();
    // tasks.id primary key (0001) and task_events.id unique (0002) — the
    // server-side dedupe on client-minted ids, so a duplicate replay is
    // 23505 (already-applied) and no further migration is needed.
    expect(sql).toMatch(/create table public\.tasks \([\s\S]*?id uuid primary key/);
    expect(sql).toMatch(
      /create table public\.task_events \([\s\S]*?id uuid not null unique,/,
    );
  });
});
