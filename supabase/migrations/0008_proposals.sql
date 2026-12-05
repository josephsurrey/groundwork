-- F-064 (M6): member proposals + PM approval/rejection with audited
-- application. Design anchors: §8 (M6 milestone row: PM approval flow for
-- member proposals), §7.2 (any signed-in staff member proposes; decisions
-- are PM-only at the data seam — the zones gating precedent), §7.15
-- (village-scoped from the first migration), §7.17 (correct-forward, never
-- delete — decided proposals stay listed, NO delete policy), §7.9
-- (proposals are online-managed: nothing proposal-related rides the
-- outbox), §7.13 (additive-first policy).

create table public.proposals (
  id uuid primary key,
  village_key text not null,
  -- The proposing member's account email (§7.2 — any signed-in staff).
  proposer text not null,
  -- `new` proposes a fresh schedule; `change` proposes edits to an
  -- existing one (then target_schedule_id is required).
  kind text not null check (kind in ('new', 'change')),
  -- The schedule a `change` proposes edits to; null for `new`. No delete
  -- exists anywhere, so no ON DELETE clause is needed.
  target_schedule_id uuid references public.schedules (id),
  -- The proposed schedule fields as jsonb: a full definition for `new`, a
  -- partial update for `change`. Shape/normalization are enforced at the
  -- data seam (proposal-validation paths, F-064) before the insert; the
  -- table check pins the object shape.
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  -- `pending` until the PM decides; decided rows are never re-decided
  -- (the data seam refuses, transition coverage F-064).
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  -- The audit trail: who decided, when, and (for rejections) why. A
  -- decided row always carries the decider and timestamp; a rejection
  -- always carries the reason.
  decision_by text,
  decision_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now(),
  check (status = 'pending' or (decision_by is not null and decision_at is not null)),
  check (status <> 'rejected' or decision_reason is not null),
  check (kind <> 'change' or target_schedule_id is not null)
);

comment on table public.proposals is
  'Groundwork member schedule proposals (M6, F-064). Every row carries village_key (§7.15); rows are never deleted or re-decided — decided proposals stay listed (§7.17 correct-forward).';
comment on column public.proposals.payload is
  'The proposed schedule fields as jsonb: full definition for kind ''new'', partial update for kind ''change''.';
comment on column public.proposals.decision_reason is
  'The PM''s recorded rejection reason; null while pending or approved.';

create index proposals_village_status_idx
  on public.proposals (village_key, status);

-- F-064: the application provenance. Approval applies the payload through
-- the SAME schedule seam methods F-062 shipped (no side door) and stamps
-- the approving proposal's id on the created/updated schedule's audit
-- provenance (created_by/edited_by carry the rest of the trail); null =
-- the PM defined or edited the schedule directly.
alter table public.schedules
  add column origin_proposal_id uuid references public.proposals (id);

comment on column public.schedules.origin_proposal_id is
  'F-064: the proposal whose approval created or last updated this schedule; null = direct PM write.';

alter table public.proposals enable row level security;

-- Signed-in users of the village may read proposals, including decided
-- rows (the 0004 zones precedent: phase 1 has exactly one village, so
-- membership = signed in, §7.15). Per-member visibility (own + pending for
-- members, all for the PM) is enforced at the data seam, not in RLS
-- predicates (the permission-rules-at-the-seam precedent).
create policy "proposals_select_signed_in"
  on public.proposals for select
  to authenticated
  using (true);

-- A signed-in member may file a proposal, attributed to themselves. RLS
-- requires authentication and self-attribution, per the 0001/0002/0004
-- precedent (permission rules live at the seam, not in RLS predicates).
create policy "proposals_insert_signed_in"
  on public.proposals for insert
  to authenticated
  with check (proposer = auth.email());

-- PM decisions need an update path. Same precedent as
-- schedules_update_signed_in (0007): the PM-only gate is enforced at the
-- data seam; RLS only requires authentication.
create policy "proposals_update_signed_in"
  on public.proposals for update
  to authenticated
  using (true)
  with check (true);

-- §7.17 correct-forward: there is deliberately NO delete policy on
-- proposals — decided rows stay, resolvable by id.
