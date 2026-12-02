-- F-045 (M5): zones and villas — the data foundation for the map screen
-- (F-046) and task→zone assignment (F-048).
-- Design anchors: §7.6 (the PM or lead draws zones and villas; zones are
-- editable ongoing), §7.15 (village-scoped from the first migration),
-- §7.17 (correct-forward, never delete — soft-retire, no delete policy),
-- §7.13 (additive-only migrations; a failed migration halts rather than
-- half-applies).

create table public.zones (
  id uuid primary key,
  village_key text not null,
  -- 'zone' = area drawn as a polygon (≥3 ordered points); 'villa' = point
  -- of interest marked with a single pin. One table carries both; the kind
  -- selects the geometry rules (checked below).
  kind text not null
    check (kind in ('zone', 'villa')),
  name text not null check (char_length(name) between 1 and 200),
  -- Ordered point list as jsonb: [{"lat": ..., "lon": ...}, ...]. The
  -- per-point shape and the kind-specific point counts are enforced at the
  -- data seam (zone-validation, F-045); the table check pins the array
  -- shape and the geometry-by-kind rule the seam's lists rely on.
  points jsonb not null
    check (jsonb_typeof(points) = 'array'),
  created_by text not null,
  created_at timestamptz not null default now(),
  edited_by text,
  edited_at timestamptz,
  -- §7.17 soft-retire marker: retired rows are never deleted; they drop
  -- out of the active listings (pickers, suggestions) but stay resolvable
  -- by id so historical task references stay valid.
  retired boolean not null default false,
  -- Geometry-by-kind: a zone polygon has ≥3 points; a villa pin exactly 1.
  constraint zones_kind_geometry check (
    (kind = 'zone' and jsonb_array_length(points) >= 3)
    or (kind = 'villa' and jsonb_array_length(points) = 1)
  )
);

comment on table public.zones is
  'Groundwork zones and villas (M5, F-045). Every row carries village_key (§7.15); rows are never deleted — soft-retire only (§7.17).';
comment on column public.zones.kind is
  '§7.6 zone kind: ''zone'' = polygon area, ''villa'' = single-point pin.';
comment on column public.zones.points is
  '§7.6 ordered point list (polygon ≥3 points; villa pin = 1), jsonb [{lat, lon}].';
comment on column public.zones.retired is
  '§7.17 soft-retire marker: excluded from active listings, resolvable by id.';

create index zones_village_retired_idx
  on public.zones (village_key, retired);

alter table public.zones enable row level security;

-- Signed-in users of the village may read zones, including retired rows
-- (0001 precedent: phase 1 has exactly one village, so membership =
-- signed in, §7.15). Reads stay open to signed-in staff (F-045 AC 2).
create policy "zones_select_signed_in"
  on public.zones for select
  to authenticated
  using (true);

-- A signed-in PM may draw a zone, attributed to themselves. The PM-only
-- gate is enforced at the data seam (createSupabaseZones, F-045); RLS
-- requires authentication and self-attribution, per the 0001/0002
-- precedent (permission rules live at the seam, not in RLS predicates).
create policy "zones_insert_signed_in"
  on public.zones for insert
  to authenticated
  with check (created_by = auth.email());

-- Zone edits (geometry/name) and soft-retires need an update path. Same
-- precedent as tasks_update_signed_in (0002): PM gating is enforced at the
-- data seam; RLS only requires authentication.
create policy "zones_update_signed_in"
  on public.zones for update
  to authenticated
  using (true)
  with check (true);

-- §7.17 correct-forward: there is deliberately NO delete policy on zones —
-- retired rows stay, resolvable by id.
