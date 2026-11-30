-- F-021 (M3): task lifecycle — claim/assign, team/specialty tags, and the
-- append-only task_events history.
-- Design anchors: §7.2 (roles; teams are cross-capable, enforced by the
-- claim model, not permissions), §7.3 (hybrid assignment — team tag +
-- optional specialty tags, unassigned claimable by anyone, PM assigns),
-- §7.4 (New → Assigned/Claimed → Done; every transition records actor +
-- timestamp), §7.5 (the record of who marked it done is mandatory), §7.15
-- (village-scoped from the first migration), §7.17 (correct-forward, never
-- delete).

-- Team/specialty tags (§7.3) and the current owner. Nullable/empty until the
-- PM tags or corrects the task (Amendment 2026-12-01, D3 — capture never
-- tags); untagged tasks are claimable by anyone (D4). owner_id is the
-- claimer's or assignee's email (the identity key), null while new/released.
alter table public.tasks
  add column team text
    check (team in ('gardening', 'lawn')),
  add column specialty_tags text[] not null default '{}'
    check (array_length(specialty_tags, 1) is null or array_length(specialty_tags, 1) <= 10),
  add column owner_id text,
  -- D1 (Amendment 2026-12-01): §7.4's optional "blocked" status is deferred;
  -- the lifecycle is exactly these three statuses.
  add constraint tasks_status_lifecycle
    check (status in ('new', 'assigned', 'done'));

comment on column public.tasks.team is
  '§7.3 team tag routing the task into a team queue; null = untagged (D4).';
comment on column public.tasks.specialty_tags is
  '§7.3 optional specialty tags (e.g. irrigation).';
comment on column public.tasks.owner_id is
  '§7.3/§7.4 current owner (claimer or PM assignee email); null while new.';

-- Append-only event history (§7.4, §7.9, §7.17): every lifecycle mutation
-- appends a row; there is deliberately NO update and NO delete policy below.
-- The event shape (id/task/type/actor/at/payload) is what M4's offline
-- outbox replays (§7.9).
create table public.task_events (
  -- Server-assigned append order: oldest → newest survives same-timestamp
  -- events (listTaskEvents orders by it).
  seq bigint generated always as identity primary key,
  id uuid not null unique,
  task_id uuid not null references public.tasks (id),
  village_key text not null,
  type text not null
    check (type in ('created', 'claimed', 'assigned', 'released', 'completed', 'tagged')),
  actor_id text not null,
  at timestamptz not null default now(),
  payload jsonb not null default '{}'::jsonb
);

comment on table public.task_events is
  'Append-only task lifecycle history (M3). Every transition records actor + timestamp (§7.4); rows are never updated or deleted (§7.17).';

create index task_events_task_id_seq_idx
  on public.task_events (task_id, seq);

alter table public.task_events enable row level security;

-- Signed-in users of the village may read the history (0001 precedent:
-- phase 1 has exactly one village, so membership = signed in, §7.15).
create policy "task_events_select_signed_in"
  on public.task_events for select
  to authenticated
  using (true);

-- Events are attributed to the caller, mirroring tasks_insert_signed_in.
create policy "task_events_insert_signed_in"
  on public.task_events for insert
  to authenticated
  with check (actor_id = auth.email());

-- Status transitions need an update path on tasks (0001 shipped none).
-- Lifecycle permission rules (PM-only assign and tag corrections,
-- owner-or-PM complete/release) are enforced at the data seam in M3; RLS
-- only requires authentication, and per-village filtering tightens when
-- multi-village onboarding lands (0001 precedent).
create policy "tasks_update_signed_in"
  on public.tasks for update
  to authenticated
  using (true)
  with check (true);

-- §7.17 correct-forward: there is still deliberately NO delete policy on
-- tasks (0001) and, beyond the insert/select pair above, NO update and NO
-- delete policy on task_events — the history is append-only by policy.
