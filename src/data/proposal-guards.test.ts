import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-066 probe guards (gv-tester): migration 0008 (proposals, F-064) shipped
// with no schema-inspection guard — the 0007 schedules guard (F-062) pinned
// its own migration, but the proposals migration's RLS shape and §7.17
// no-delete contract were pinned by no test. Text-only assertions on the
// migration file; no live database is touched (the 0004/0007 guards'
// precedent).

const PROPOSALS_SQL = (): string =>
  readFileSync(
    new URL("../../supabase/migrations/0008_proposals.sql", import.meta.url),
    "utf8",
  );

describe("migration 0008 guard (F-066 probe — the 0007 schema-inspection precedent)", () => {
  it("enables RLS and ships select/insert/update policies with self-attribution on insert (the 0001/0002/0004 precedent)", () => {
    const text = PROPOSALS_SQL();
    expect(text).toMatch(
      /alter table public\.proposals enable row level security/,
    );
    expect(text).toMatch(/on public\.proposals for select/);
    expect(text).toMatch(/on public\.proposals for insert/);
    expect(text).toMatch(/with check \(proposer = auth\.email\(\)\)/);
    expect(text).toMatch(/on public\.proposals for update/);
  });

  it("ships NO delete policy for proposals (§7.17 correct-forward: decided rows stay listed)", () => {
    const text = PROPOSALS_SQL();
    expect(text).not.toMatch(/on public\.proposals for delete/);
    expect(text).not.toMatch(/drop table/);
  });

  it("carries the village key on every row (§7.15) and keeps decided rows auditable", () => {
    const text = PROPOSALS_SQL();
    expect(text).toMatch(/create table public\.proposals/);
    expect(text).toMatch(/village_key text not null/);
    expect(text).toMatch(/status text not null default 'pending'/);
    expect(text).toMatch(/decision_by text/);
    expect(text).toMatch(/decision_at timestamptz/);
    expect(text).toMatch(/decision_reason text/);
    // Decided rows always carry the decider + timestamp; a rejection always
    // carries the reason (the audit trail the seam's transition pinning
    // assumes server-side).
    expect(text).toMatch(
      /check \(status = 'pending' or \(decision_by is not null and decision_at is not null\)\)/,
    );
    expect(text).toMatch(/check \(status <> 'rejected' or decision_reason is not null\)/);
  });
});
