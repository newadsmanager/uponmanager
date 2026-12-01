-- =====================================================================
-- AI Ads Manager — Migration 0005: Phase 3 (AI analysis + campaign build)
-- Run after 0004. Safe to re-run.
-- =====================================================================

-- Frames (JPEG stills) extracted from a video in the browser and analysed by AI.
alter table public.ai_analysis
  add column if not exists frame_paths text[] not null default '{}',
  add column if not exists locale text not null default 'en' check (locale in ('en', 'ar')),
  add column if not exists is_simulated boolean not null default false;

alter table public.ai_campaign_recommendations
  add column if not exists is_simulated boolean not null default false;

-- Campaign build: which Page / Instagram account / creative, and resumable progress.
alter table public.campaigns
  add column if not exists creative_id uuid references public.uploaded_creatives (id) on delete set null,
  add column if not exists page_id uuid references public.facebook_pages (id) on delete set null,
  add column if not exists instagram_account_id uuid references public.instagram_accounts (id) on delete set null,
  add column if not exists build_state jsonb not null default '{}',
  add column if not exists config jsonb not null default '{}',
  add column if not exists last_synced_at timestamptz;

create index if not exists campaigns_creative_idx on public.campaigns (creative_id);
create index if not exists ai_recs_creative_idx on public.ai_campaign_recommendations (creative_id);

-- ---------------------------------------------------------------------
-- Money already committed this month by live campaigns (minor units).
-- Used by Edge Functions (service role) to enforce max_monthly_spend.
-- ---------------------------------------------------------------------
create or replace function public.get_committed_spend(p_business_id uuid, p_exclude_campaign uuid default null)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(max_spend_cents), 0)::bigint
    from public.campaigns
   where business_id = p_business_id
     and status in ('publishing', 'in_review', 'active')
     and (p_exclude_campaign is null or id <> p_exclude_campaign)
     and (end_time is null or end_time >= date_trunc('month', now()));
$$;

revoke all on function public.get_committed_spend(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_committed_spend(uuid, uuid) to service_role;

-- The usage snapshot now also reports committed spend (for the wizard).
create or replace function public.get_business_usage(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_month_start timestamptz := date_trunc('month', now());
begin
  if not (public.owns_business(p_business_id) or public.is_admin()) then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'limits', public.get_plan_limits(p_business_id),
    'selected_ad_accounts',
      (select count(*) from public.ad_accounts where business_id = p_business_id and is_selected),
    'campaigns',
      (select count(*) from public.campaigns where business_id = p_business_id and status <> 'deleted'),
    'ai_analyses_this_month',
      (select count(*) from public.ai_analysis
        where business_id = p_business_id and created_at >= v_month_start),
    'optimizations_this_month',
      (select count(*) from public.optimization_logs
        where business_id = p_business_id and executed and created_at >= v_month_start),
    'creatives',
      (select count(*) from public.uploaded_creatives where business_id = p_business_id and not is_archived),
    'committed_spend_cents', public.get_committed_spend(p_business_id, null)
  );
end;
$$;
