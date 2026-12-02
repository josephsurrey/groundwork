-- F-035 rework (M4): photo re-upload retry path — a storage UPDATE policy.
-- Design anchors: §7.5 (photos captured at creation, private bucket),
-- §7.9 (queue locally, sync when connectivity returns), §7.17
-- (correct-forward, never delete), §7.13 (additive-only migrations).

-- The sync engine's flush uploads queued photos with upsert
-- ({ upsert: true }, supabase.ts uploadQueuedPhoto): the deterministic
-- paths (taskPhotoPath/completedPhotoPath) make a re-upload after a partial
-- apply idempotent — a first attempt can land the photo and then lose the
-- task/event write to a transient failure (the exact condition M4 exists
-- for), and the retry re-uploads the same object.
--
-- 0001 granted only INSERT + SELECT on storage.objects for task-photos, but
-- Supabase storage RLS checks an upsert that overwrites an existing object
-- as an UPDATE (access control: storage.upsert requires UPDATE permission on
-- storage.objects when the object exists) — so the retry was refused (403)
-- and the record poisoned without ever syncing despite connectivity.
--
-- This policy is additive-only: the re-upload is the same write the first
-- attempt performs (same bucket, same authenticated caller, same path
-- derived from the client-minted task id), so it mirrors the insert policy
-- exactly. There is still deliberately NO delete policy (§7.17).
create policy "task_photos_update_signed_in"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'task-photos')
  with check (bucket_id = 'task-photos');
