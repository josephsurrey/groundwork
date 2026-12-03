-- F-048 (M5): task→zone assignment — capture-time zone picker, map-tap
-- resolve, GPS nearest-zone auto-suggest, and PM zone correction.
-- Design anchors: §7.6 (tasks located by picking a zone/villa, tapping the
-- map, or GPS — nearest zone auto-suggested; zones/villas are PM-drawn),
-- §7.17 (correct-forward: a wrong zone is corrected with a recorded event,
-- never deleted), §7.9 (offline capture queues through the existing
-- create-task outbox record — the zone id rides the task row), §7.13
-- (additive-first policy).

-- The task's current zone/villa reference (F-048). Nullable: §7.6 offers
-- three location modes and zone selection is optional — capture without a
-- zone stays valid. The reference is by id; retired zones keep their rows
-- (0004's soft-retire) so historical references stay valid, and there is
-- deliberately NO delete anywhere, so no ON DELETE clause is needed.
alter table public.tasks
  add column zone_id uuid references public.zones (id);

comment on column public.tasks.zone_id is
  '§7.6 zone/villa the task belongs to (F-048); null = no zone attached. Corrected via zoned events (§7.17).';

-- F-048 adds the "zoned" event type for PM zone corrections (§7.17
-- correct-forward, the tagged-event pattern): 0002's check constraint
-- enumerates the event types, so it is replaced with the extended set.
alter table public.task_events drop constraint task_events_type_check;
alter table public.task_events
  add constraint task_events_type_check
    check (type in ('created', 'claimed', 'assigned', 'released', 'completed', 'tagged', 'zoned'));

-- §7.17: nothing else changes — no delete policy appears (tasks 0001,
-- task_events 0002, zones 0004), and the existing tasks update policy
-- (0002) already covers the row write; the PM-only rule for zone
-- corrections is enforced at the data seam, as with assign/tags.
