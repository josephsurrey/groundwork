-- F-007 (M2): first Groundwork schema migration.
-- Design anchors: §7.5 (photos and location captured at creation), §7.7
-- (optional resident-request fields), §7.15 (village-scoped from the first
-- migration; phase 1 runs exactly one village), §7.17 (correct-forward —
-- tasks are corrected with follow-up edits, never removed).

create table public.tasks (
  id uuid primary key,
  village_key text not null,
  description text not null check (char_length(description) between 1 and 2000),
  -- Storage paths within the task-photos bucket (§6: 1-2 photos per task).
  photo_refs text[] not null default '{}'
    check (array_length(photo_refs, 1) is null or array_length(photo_refs, 1) <= 2),
  location_source text not null default 'none'
    check (location_source in ('gps', 'manual', 'none')),
  location_lat double precision,
  location_lon double precision,
  location_accuracy_m double precision,
  location_note text,
  -- Status transitions are M3: the column exists, nothing writes past
  -- 'new' until that migration ships.
  status text not null default 'new',
  -- Optional resident-request fields (§7.7): all nullable, minimal-PII
  -- default — the requester's name is optional and off by default in the UI.
  resident_unit text,
  resident_lumin_ref text,
  resident_requester_name text,
  created_by text not null,
  created_at timestamptz not null default now()
);

comment on table public.tasks is
  'Groundwork tasks (M2). Every row carries village_key from day one (§7.15).';

alter table public.tasks enable row level security;

-- Signed-in users of the village may read tasks. Phase 1 has exactly one
-- village (§7.15), so membership is equivalent to being signed in;
-- per-village policy filtering tightens when multi-village onboarding lands.
create policy "tasks_select_signed_in"
  on public.tasks for select
  to authenticated
  using (true);

-- A signed-in user may create a task, attributed to themselves.
create policy "tasks_insert_signed_in"
  on public.tasks for insert
  to authenticated
  with check (created_by = auth.email());

-- §7.17 correct-forward: there is deliberately NO delete policy. No update
-- policy yet either — M3 status transitions ship their own migration first.

-- Photo storage (§7.5: photos captured at creation). The bucket is private;
-- upload happens from the client with the caller's JWT.
insert into storage.buckets (id, name, public)
values ('task-photos', 'task-photos', false)
on conflict (id) do nothing;

create policy "task_photos_insert_signed_in"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'task-photos');

create policy "task_photos_select_signed_in"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'task-photos');
