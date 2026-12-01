-- =====================================================================
-- AI Ads Manager — Migration 0003: Private storage bucket + policies
-- Run after 0002_functions_rls.sql
--
-- Object path convention:  {business_id}/{uuid}.{ext}
-- The bucket is PRIVATE. The browser shows previews with short-lived
-- signed URLs; Edge Functions read files with the service role.
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'creatives',
  'creatives',
  false,
  524288000, -- 500 MB. Your Supabase plan's global upload limit also applies (Free plan: 50 MB).
  array['video/mp4', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "creatives_read_own" on storage.objects;
create policy "creatives_read_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'creatives' and (public.owns_business_path(name) or public.is_admin()));

drop policy if exists "creatives_insert_own" on storage.objects;
create policy "creatives_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'creatives' and public.owns_business_path(name));

drop policy if exists "creatives_delete_own" on storage.objects;
create policy "creatives_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'creatives' and public.owns_business_path(name));

-- No UPDATE policy: uploaded files are immutable (upload a new file instead).
