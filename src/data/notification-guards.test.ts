import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// F-074 guard: migration 0009 (per-user notification preferences +
// web-push subscriptions) is pinned against the file — the 0004/0007
// schema-inspection precedent (F-066's reality-check convention: the
// assertions below were written against the shipped text and stay matched
// to it). All assertions are on file text (text-only working agreement);
// no live database is touched — applying migrations is the gated deploy
// pipeline's job (§7.13), never an agent's.

const NOTIFICATIONS_SQL = (): string =>
  readFileSync(
    new URL("../../supabase/migrations/0009_notifications.sql", import.meta.url),
    "utf8",
  );

describe("migration 0009 guard (F-074 — the 0004/0007 schema-inspection precedent)", () => {
  it("carries the village key on every row as a not-null column (§7.15)", () => {
    const text = NOTIFICATIONS_SQL();
    expect(text).toMatch(/create table public\.notification_preferences/);
    expect(text).toMatch(/create table public\.push_subscriptions/);
    expect(text.match(/village_key text not null/g)?.length).toBe(2);
  });

  it("pins the preferences shape: user_id primary key, three default-off toggles (§7.10, §3)", () => {
    const text = NOTIFICATIONS_SQL();
    expect(text).toMatch(/user_id text primary key/);
    expect(text).toMatch(/push_enabled boolean not null default false/);
    expect(text).toMatch(/team_queue_push boolean not null default false/);
    expect(text).toMatch(/digest_enabled boolean not null default false/);
    expect(text).toMatch(/updated_at timestamptz not null default now/);
  });

  it("pins the subscriptions shape: endpoint unique, push key material not null (§7.10, §7.7)", () => {
    const text = NOTIFICATIONS_SQL();
    expect(text).toMatch(/id uuid primary key/);
    expect(text).toMatch(/user_id text not null/);
    expect(text).toMatch(/endpoint text not null unique/);
    expect(text).toMatch(/p256dh text not null/);
    expect(text).toMatch(/auth text not null/);
    expect(text).toMatch(/user_agent text,/);
  });

  it("enables RLS on BOTH tables", () => {
    const text = NOTIFICATIONS_SQL();
    expect(
      text.match(/alter table public\.\w+ enable row level security/g)?.length,
    ).toBe(2);
  });

  it("ships an owner-only policy set on both tables (§7.10 per-user; the 0001/0002 identity precedent)", () => {
    const text = NOTIFICATIONS_SQL();
    // Exactly four policies per table, every one scoped to the owner.
    expect(
      text.match(/create policy "notification_preferences_\w+_owner"/g)?.length,
    ).toBe(4);
    expect(
      text.match(/create policy "push_subscriptions_\w+_owner"/g)?.length,
    ).toBe(4);
    // Five owner comparisons per table: select, insert, update (using +
    // with-check), delete (pinned to the shipped text, F-066's
    // reality-check convention).
    expect(text.match(/user_id = auth\.email\(\)/g)?.length).toBe(10);
    // No signed-in-wide policy exists: these are per-user rows, not the
    // domain tables (§7.10 — per-user tuning, owner-only RLS).
    expect(text).not.toMatch(/_signed_in/);
    expect(text).not.toMatch(/using \(true\)/);
    expect(text).not.toMatch(/with check \(true\)/);
  });

  it("ships delete policies ONLY on the two new tables (unsubscribe; §7.17 domain tables stay undeletable)", () => {
    const text = NOTIFICATIONS_SQL();
    expect(
      text.match(/on public\.notification_preferences for delete/g)?.length,
    ).toBe(1);
    expect(
      text.match(/on public\.push_subscriptions for delete/g)?.length,
    ).toBe(1);
    // No other table gains a delete policy from this migration.
    expect(
      text.match(
        /on public\.(?!notification_preferences|push_subscriptions)\w+ for delete/g,
      ),
    ).toBeNull();
  });

  it("stays additive-only: nothing is dropped or altered", () => {
    const text = NOTIFICATIONS_SQL();
    expect(text).not.toMatch(/drop /);
    expect(text).not.toMatch(/alter table public\.\w+ add column/);
  });

  it("scopes EVERY policy to the authenticated role (tester addition, 2026-12-09)", () => {
    // A Postgres policy without an explicit `to` clause applies to PUBLIC —
    // anon included. Nothing else in this guard would catch a policy whose
    // `to authenticated` clause was dropped (the owner predicate alone does
    // not re-scope the role), so the role target is pinned exactly: 8
    // policies, 8 `to authenticated` clauses, no policy left unscoped.
    const text = NOTIFICATIONS_SQL();
    expect(text.match(/create policy "/g)?.length).toBe(8);
    expect(text.match(/to authenticated/g)?.length).toBe(8);
  });
});
