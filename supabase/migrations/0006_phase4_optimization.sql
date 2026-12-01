-- =====================================================================
-- AI Ads Manager — Migration 0006: Phase 4 (reporting + AI optimization)
-- Run after 0005. Safe to re-run.
-- =====================================================================

-- Optimization log lifecycle:
--   executed  – applied automatically within the customer's rules
--   proposed  – AI suggestion waiting for the customer (autonomous optimization OFF)
--   applied   – proposal approved by the customer and executed
--   dismissed – proposal rejected by the customer
--   skipped   – nothing to do / not enough data (manual runs only)
--   failed    – Meta refused the change
alter table public.optimization_logs
  add column if not exists state text not null default 'executed'
    check (state in ('executed', 'proposed', 'applied', 'dismissed', 'skipped', 'failed')),
  add column if not exists metrics jsonb,
  add column if not exists proposed_change jsonb,
  add column if not exists decided_by uuid references auth.users (id) on delete set null,
  add column if not exists decided_at timestamptz;

create index if not exists opt_logs_state_idx on public.optimization_logs (business_id, state);

-- When performance was last pulled / the campaign was last optimized.
alter table public.campaigns
  add column if not exists insights_synced_at timestamptz,
  add column if not exists last_optimized_at timestamptz;

create index if not exists campaigns_live_idx on public.campaigns (status) where status in ('in_review', 'active', 'paused');

-- Raw Meta webhook deliveries (server-only; kept 30 days for debugging).
create table if not exists public.meta_webhook_events (
  id           bigint generated always as identity primary key,
  object       text not null,
  entry_id     text,
  field        text,
  payload      jsonb not null,
  processed_at timestamptz,
  error        text,
  received_at  timestamptz not null default now()
);
create index if not exists webhook_events_received_idx on public.meta_webhook_events (received_at desc);
alter table public.meta_webhook_events enable row level security;  -- no policies: service role only
revoke all on public.meta_webhook_events from anon, authenticated;

-- Aggregated performance for one business over a date range (used by analytics).
create or replace function public.get_performance_totals(p_business_id uuid, p_from date, p_to date)
returns table (
  campaign_id uuid, impressions bigint, reach bigint, clicks bigint, spend numeric,
  leads bigint, conversions bigint, days integer
)
language sql
stable
security definer
set search_path = public
as $$
  select cp.campaign_id,
         sum(cp.impressions)::bigint, sum(cp.reach)::bigint, sum(cp.clicks)::bigint, sum(cp.spend),
         sum(cp.leads)::bigint, sum(cp.conversions)::bigint, count(distinct cp.date_start)::int
    from public.campaign_performance cp
   where cp.business_id = p_business_id
     and cp.level = 'campaign'
     and cp.date_start between p_from and p_to
     and (public.owns_business(p_business_id) or public.is_admin())
   group by cp.campaign_id;
$$;
revoke all on function public.get_performance_totals(uuid, date, date) from anon;
