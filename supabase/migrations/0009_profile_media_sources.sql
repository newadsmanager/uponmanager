-- Source metadata for creatives imported from connected Facebook/Instagram profiles.
alter table public.uploaded_creatives
  add column if not exists source_platform text check (source_platform in ('upload', 'facebook', 'instagram'));

alter table public.uploaded_creatives
  add column if not exists source_meta_id text;

alter table public.uploaded_creatives
  add column if not exists source_url text;

alter table public.uploaded_creatives
  add column if not exists source_caption text;

update public.uploaded_creatives
set source_platform = 'upload'
where source_platform is null;

alter table public.uploaded_creatives
  alter column source_platform set default 'upload';

alter table public.uploaded_creatives
  alter column source_platform set not null;

create unique index if not exists uploaded_creatives_source_unique
  on public.uploaded_creatives (business_id, source_platform, source_meta_id)
  where source_meta_id is not null;
