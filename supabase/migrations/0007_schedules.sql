-- F-062 (M6): seasonal recurring schedules — PM-defined schedules that
-- expand into ordinary generated tasks carrying provenance.
-- Design anchors: §8 (M6 milestone row: flexible seasonal recurring
-- schedules, generated tasks visible ahead), §7.6 (PM-gated writes — the
-- same gating model as zones per the F-045 ratification: PM-only, no lead
-- role), §7.15 (village-scoped from the first migration), §7.17
-- (correct-forward, never delete — soft-retire, no delete policy), §7.9
-- (schedules are online-managed: nothing schedule-related rides the
-- outbox), §7.13 (additive-first policy).

create table public.schedules (
  id uuid primary key,
  village_key text not null,
  -- The generated tasks' description (and the F-063 UI label). Same bound
  -- as zones.name (0004) and the seam validator (SCHEDULE_TITLE_MAX_LENGTH).
  title text not null check (char_length(title) between 1 and 200),
  -- §7.3 team tag routing the generated tasks' queue; null = untagged.
  -- Same vocabulary as tasks.team (0002).
  team text check (team in ('gardening', 'lawn')),
  -- §7.3 specialty tags copied onto every generated task. Shape/count are
  -- enforced at the data seam (schedule-validation); the table check pins
  -- the array shape.
  specialty_tags jsonb not null default '[]'::jsonb
    check (jsonb_typeof(specialty_tags) = 'array'),
  -- §7.6 zone/villa reference (FK'd to zones — 0006); null = generated
  -- tasks carry no zone. There is deliberately NO delete anywhere, so no
  -- ON DELETE clause is needed.
  zone_id uuid references public.zones (id),
  -- Inclusive season window as local dates (single-village local time, §8
  -- — no timezone math beyond the calendar date). Malformed dates are
  -- refused at the data seam; the date type is the table-level baseline.
  season_start date not null,
  season_end date not null,
  -- Weeks between occurrences (1 = weekly … 52 = yearly-ish), anchored to
  -- seasonStart's week by the expansion engine (schedule-expansion.ts).
  interval_weeks smallint not null
    check (interval_weeks between 1 and 52),
  -- Which weekdays (ISO 1 = Monday … 7 = Sunday) the schedule fires on.
  -- Non-empty and within the vocabulary at the table level; duplicates are
  -- refused at the data seam (validateWeekdays).
  weekdays smallint[] not null
    check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  created_by text not null,
  created_at timestamptz not null default now(),
  edited_by text,
  edited_at timestamptz,
  -- §7.17 soft-retire marker: retired rows are never deleted; they drop
  -- out of the active listings but stay resolvable by id.
  retired boolean not null default false
);

comment on table public.schedules is
  'Groundwork seasonal recurring schedules (M6, F-062). Every row carries village_key (§7.15); rows are never deleted — soft-retire only (§7.17).';
comment on column public.schedules.interval_weeks is
  'Weeks between occurrences (1 = weekly), anchored to seasonStart''s week.';
comment on column public.schedules.weekdays is
  'ISO weekday numbers (1 = Monday … 7 = Sunday) the schedule fires on.';
comment on column public.schedules.retired is
  '§7.17 soft-retire marker: excluded from active listings, resolvable by id.';

create index schedules_village_retired_idx
  on public.schedules (village_key, retired);

-- F-062: generated-task provenance. An occurrence materializes as an
-- ORDINARY task (it rides every existing read path) plus three nullable
-- provenance columns; null = captured task. generation_run_id is
-- client-minted with no side table — the run id''s idempotence truth lives
-- in these rows (re-running the same run id skips occurrences the table
-- already holds); the provenance index serves that check.
alter table public.tasks
  add column schedule_id uuid references public.schedules (id),
  add column generation_run_id uuid,
  add column scheduled_for date;

comment on column public.tasks.schedule_id is
  '§8 schedule the task was generated from (F-062); null = captured task.';
comment on column public.tasks.generation_run_id is
  '§8 generation run id (F-062); client-minted, idempotence per run id.';
comment on column public.tasks.scheduled_for is
  '§8 occurrence date the task covers (F-062); null = captured task.';

create index tasks_provenance_idx
  on public.tasks (schedule_id, generation_run_id);

alter table public.schedules enable row level security;

-- Signed-in users of the village may read schedules, including retired
-- rows (the 0004 zones precedent: phase 1 has exactly one village, so
-- membership = signed in, §7.15).
create policy "schedules_select_signed_in"
  on public.schedules for select
  to authenticated
  using (true);

-- A signed-in PM may define a schedule, attributed to themselves. The
-- PM-only gate is enforced at the data seam (createSupabaseSchedules,
-- F-062); RLS requires authentication and self-attribution, per the
-- 0001/0002/0004 precedent (permission rules live at the seam, not in RLS
-- predicates).
create policy "schedules_insert_signed_in"
  on public.schedules for insert
  to authenticated
  with check (created_by = auth.email());

-- Schedule edits and soft-retires need an update path. Same precedent as
-- zones_update_signed_in (0004): PM gating is enforced at the data seam;
-- RLS only requires authentication.
create policy "schedules_update_signed_in"
  on public.schedules for update
  to authenticated
  using (true)
  with check (true);

-- §7.17 correct-forward: there is deliberately NO delete policy on
-- schedules — retired rows stay, resolvable by id.
