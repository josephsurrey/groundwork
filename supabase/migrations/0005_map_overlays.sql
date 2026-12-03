-- F-047 (M5): the PM's marked-up map overlay — the image over the satellite
-- basemap the PM traces zone boundaries onto (F-046 drawing, F-047 trace
-- mode). Design anchors: §7.6 (the PM or lead draws zones and villas,
-- tracing over an overlay of the village's existing marked-up map), §10.2
-- (Joseph supplies the overlay file), §7.15 (village-scoped), §7.17
-- (correct-forward, never delete), §7.13 (additive-only migrations; a
-- failed migration halts rather than half-applies).
-- PDF overlay support is DEFERRED for M5 (dated amendment): the mime check
-- admits image/png, image/jpeg, image/webp only.

create table public.map_overlays (
  id uuid primary key,
  village_key text not null,
  -- Storage path of the image inside the private map-overlays bucket
  -- (this adapter uploads the bytes before the row insert: a row never
  -- points at a missing object). Reads resolve it to a short-lived
  -- signed URL — the bucket stays private because a marked-up village
  -- map can name villas.
  image_ref text not null,
  mime text not null
    check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  filename text not null,
  -- Rectangular extent as jsonb {"south":..,"west":..,"north":..,"east":..}
  -- (latitudes/longitudes in degrees). Ordering (south < north, west <
  -- east) and ranges are enforced at the data seam (overlay-validation,
  -- F-047); the table check pins the jsonb shape.
  bounds jsonb not null
    check (jsonb_typeof(bounds) = 'object'),
  -- 0–1; persisted so a reload restores it (F-047 deliverable 2).
  opacity double precision not null
    check (opacity >= 0 and opacity <= 1),
  -- Persisted visibility toggle (F-047 deliverable 2).
  visible boolean not null default true,
  uploaded_by text not null,
  uploaded_at timestamptz not null default now(),
  edited_by text,
  edited_at timestamptz
);

comment on table public.map_overlays is
  'Groundwork map overlays (M5, F-047). One active overlay per village (upload replaces); rows are never deleted (§7.17).';
comment on column public.map_overlays.image_ref is
  'Storage path in the private map-overlays bucket; reads resolve a short-lived signed URL.';
comment on column public.map_overlays.bounds is
  'Rectangular extent jsonb {south, west, north, east}; seam-enforced ordering/ranges (F-047).';
comment on column public.map_overlays.opacity is
  'Overlay opacity 0–1, persisted (F-047 deliverable 2).';

create unique index map_overlays_village_unique_idx
  on public.map_overlays (village_key);

alter table public.map_overlays enable row level security;

-- Signed-in users of the village may read the overlay (0001/0004
-- precedent: phase 1 has exactly one village, so membership = signed in,
-- §7.15). Non-PMs see the overlay on the map but get no controls (the
-- screen gates controls; RLS gates the row).
create policy "map_overlays_select_signed_in"
  on public.map_overlays for select
  to authenticated
  using (true);

-- A signed-in PM may upload the overlay, attributed to themselves. The
-- PM-only gate is enforced at the data seam (createSupabaseOverlays,
-- F-047); RLS requires authentication and self-attribution, per the
-- 0001/0002/0004 precedent (permission rules live at the seam, not in RLS
-- predicates).
create policy "map_overlays_insert_signed_in"
  on public.map_overlays for insert
  to authenticated
  with check (uploaded_by = auth.email());

-- Overlay edits (bounds/opacity/visibility) need an update path. Same
-- precedent as zones_update_signed_in (0004): PM gating is enforced at the
-- data seam; RLS only requires authentication.
create policy "map_overlays_update_signed_in"
  on public.map_overlays for update
  to authenticated
  using (true)
  with check (true);

-- §7.17 correct-forward: there is deliberately NO delete policy — an
-- upload replaces the previous record's fields at the seam (update), and
-- rows are never destroyed.

-- The private bucket the adapter uploads to (F-047). Private (public =
-- false): a marked-up village map can name villas — the task-photos
-- bucket's privacy reasoning (0001). The storage.objects policies mirror
-- 0001's task-photos pair: upload from the client with the caller's JWT,
-- and signed-in users may read (they mint short-lived signed URLs for the
-- overlay image).
insert into storage.buckets (id, name, public)
values ('map-overlays', 'map-overlays', false)
on conflict (id) do nothing;

create policy "map_overlays_storage_insert_signed_in"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'map-overlays');

create policy "map_overlays_storage_select_signed_in"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'map-overlays');
