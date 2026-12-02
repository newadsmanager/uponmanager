-- Allow public-URL imports to store additional browser-supported video formats.
alter table public.uploaded_creatives
  drop constraint if exists uploaded_creatives_mime_type_check;

alter table public.uploaded_creatives
  add constraint uploaded_creatives_mime_type_check
  check (mime_type in (
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'video/x-m4v',
    'video/x-msvideo',
    'image/jpeg',
    'image/png',
    'image/webp'
  ))
  not valid;

alter table public.uploaded_creatives
  validate constraint uploaded_creatives_mime_type_check;

update storage.buckets
set allowed_mime_types = array[
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
  'video/x-msvideo',
  'image/jpeg',
  'image/png',
  'image/webp'
]
where id = 'creatives';
