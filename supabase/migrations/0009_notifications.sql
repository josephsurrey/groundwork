-- F-074 (M7): per-user notification preferences + web-push subscriptions —
-- the seam data F-075's settings screen and F-076's push plumbing read.
-- Design anchors: §7.10 (web push for assignment/claim-worthy new tasks,
-- email digests, "Digests/push may be tuned per-user in settings"), §3
-- (mixed iPhone/Android; the app stays fully usable without push — every
-- toggle defaults to false), §7.7 (minimal PII: subscription metadata only,
-- no device fingerprints beyond what push requires), §7.15 (village-scoped
-- from the first migration), §7.9 (online-managed: nothing here rides the
-- outbox), §7.13 (additive-only migrations; a failed migration halts rather
-- than half-applies).

-- One preferences row per user (owner = the account email, the 0001/0002
-- identity key). The row is optional state: a user without one has the
-- defaults (every toggle false), so no row is seeded anywhere.
create table public.notification_preferences (
  user_id text primary key,
  village_key text not null,
  push_enabled boolean not null default false,
  team_queue_push boolean not null default false,
  digest_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

comment on table public.notification_preferences is
  'Groundwork per-user notification preferences (M7, F-074, §7.10). One row per user; absent row = the defaults (all toggles off, §3: the app stays fully usable without push). Every row carries village_key (§7.15).';
comment on column public.notification_preferences.team_queue_push is
  '§7.10(b): web push for assignment/claim-worthy new tasks surfaced through the team queues.';
comment on column public.notification_preferences.digest_enabled is
  '§7.10(c): the daily email digest (open/overdue counts to the PM).';

-- Web-push subscription records (the PushManager subscription a server
-- needs to send). endpoint is the push-service URL — unique per browser/
-- device registration; re-saving the same endpoint refreshes its keys.
-- p256dh/auth are the server-minted key material web push requires (§7.7:
-- nothing beyond what push needs is stored; user_agent is the client-declared
-- device hint for the subscription list, not a fingerprint).
create table public.push_subscriptions (
  id uuid primary key,
  user_id text not null,
  village_key text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);

comment on table public.push_subscriptions is
  'Groundwork web-push subscriptions (M7, F-074, §7.10). One row per device registration; endpoint unique, re-saving refreshes the keys. Rows ARE deletable (unsubscribe, §7.10 per-user tuning) — unlike the §7.17 domain tables.';
comment on column public.push_subscriptions.p256dh is
  'The subscription''s client public key (base64url), as the PushManager subscription carries it.';
comment on column public.push_subscriptions.auth is
  'The subscription''s auth secret (base64url), as the PushManager subscription carries it.';
comment on column public.push_subscriptions.user_agent is
  'Client-declared device hint (navigator.userAgent at save time); advisory metadata for the subscription list, never a fingerprint (§7.7).';

create index push_subscriptions_village_user_idx
  on public.push_subscriptions (village_key, user_id);

alter table public.notification_preferences enable row level security;
alter table public.push_subscriptions enable row level security;

-- OWNER-ONLY access on both tables (F-074 spec deliverable 1; the 0001/0002
-- self-attribution precedent, tightened to ownership): every policy demands
-- the row's user_id match the caller's own account email. Unlike the domain
-- tables there is deliberately no signed-in-wide read — preferences and
-- subscriptions are per-user state (§7.10), and the send path (edge
-- function, service role) bypasses RLS server-side by design.
create policy "notification_preferences_select_owner"
  on public.notification_preferences for select
  to authenticated
  using (user_id = auth.email());

create policy "notification_preferences_insert_owner"
  on public.notification_preferences for insert
  to authenticated
  with check (user_id = auth.email());

create policy "notification_preferences_update_owner"
  on public.notification_preferences for update
  to authenticated
  using (user_id = auth.email())
  with check (user_id = auth.email());

create policy "notification_preferences_delete_owner"
  on public.notification_preferences for delete
  to authenticated
  using (user_id = auth.email());

create policy "push_subscriptions_select_owner"
  on public.push_subscriptions for select
  to authenticated
  using (user_id = auth.email());

create policy "push_subscriptions_insert_owner"
  on public.push_subscriptions for insert
  to authenticated
  with check (user_id = auth.email());

create policy "push_subscriptions_update_owner"
  on public.push_subscriptions for update
  to authenticated
  using (user_id = auth.email())
  with check (user_id = auth.email());

-- The delete policy backs unsubscribe (F-074 spec deliverable 1) — the one
-- sanctioned deletion in the schema, scoped to the owner's own rows.
create policy "push_subscriptions_delete_owner"
  on public.push_subscriptions for delete
  to authenticated
  using (user_id = auth.email());
