-- =====================================================================
-- AI Ads Manager — Migration 0001: Core schema
-- Run in: Supabase Dashboard → SQL Editor → New query → paste → Run
-- Safe to run once on a fresh project. Run 0002, 0003, 0004 afterwards.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Enumerated types
-- ---------------------------------------------------------------------
do $$ begin
  create type public.app_role as enum ('customer', 'admin', 'super_admin');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.connection_status as enum ('active', 'expired', 'revoked', 'error');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.media_type as enum ('video', 'image');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.creative_status as enum ('uploaded', 'analyzing', 'analyzed', 'failed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.job_status as enum ('pending', 'processing', 'completed', 'failed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.recommendation_status as enum
    ('draft', 'needs_clarification', 'validated', 'rejected', 'applied');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.campaign_status as enum
    ('draft', 'validating', 'ready', 'publishing', 'in_review', 'active',
     'paused', 'rejected', 'completed', 'error', 'deleted');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.plan_tier as enum ('trial', 'starter', 'professional', 'business', 'agency');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.subscription_status as enum
    ('trialing', 'active', 'past_due', 'canceled', 'expired');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- Shared trigger: keep updated_at current
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- =====================================================================
-- 1. profiles — one row per auth user
-- =====================================================================
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  full_name    text check (char_length(full_name) <= 120),
  avatar_url   text,
  timezone     text not null default 'UTC',
  locale       text not null default 'en' check (locale in ('en', 'ar')),  -- UI language
  is_suspended boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- =====================================================================
-- 2. businesses — the tenant boundary. Every customer row hangs off one.
-- =====================================================================
create table if not exists public.businesses (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references auth.users (id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 120),
  category         text check (char_length(category) <= 80),
  website          text check (website is null or website ~* '^https?://'),
  description      text check (char_length(description) <= 2000),
  target_customers text check (char_length(target_customers) <= 1000),
  country_code     char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  city             text check (char_length(city) <= 120),
  default_currency char(3) not null default 'USD' check (default_currency ~ '^[A-Z]{3}$'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists businesses_owner_idx on public.businesses (owner_id);

-- =====================================================================
-- 3. user_roles — RBAC. Customers cannot write here (see RLS).
-- =====================================================================
create table if not exists public.user_roles (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  role       public.app_role not null default 'customer',
  created_at timestamptz not null default now(),
  unique (user_id, role)
);
create index if not exists user_roles_user_idx on public.user_roles (user_id);

-- =====================================================================
-- 4. meta_connections — encrypted Meta user tokens (server-side only)
-- =====================================================================
create table if not exists public.meta_connections (
  id                     uuid primary key default gen_random_uuid(),
  business_id            uuid not null references public.businesses (id) on delete cascade,
  user_id                uuid not null references auth.users (id) on delete cascade,
  meta_user_id           text not null,
  meta_user_name         text,
  access_token_encrypted text not null,   -- AES-256-GCM ciphertext (base64)
  token_iv               text not null,   -- GCM nonce (base64)
  token_expires_at       timestamptz,
  scopes                 text[] not null default '{}',
  status                 public.connection_status not null default 'active',
  is_simulated           boolean not null default false,
  last_synced_at         timestamptz,
  last_error             text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (business_id, meta_user_id)
);
create index if not exists meta_connections_business_idx on public.meta_connections (business_id);

-- =====================================================================
-- 5. ad_accounts
-- =====================================================================
create table if not exists public.ad_accounts (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references public.businesses (id) on delete cascade,
  connection_id      uuid not null references public.meta_connections (id) on delete cascade,
  meta_ad_account_id text not null check (meta_ad_account_id ~ '^act_[0-9]+$'),
  name               text not null,
  currency           char(3),
  timezone_name      text,
  account_status     integer,           -- Meta: 1 = ACTIVE, 2 = DISABLED, ...
  is_selected        boolean not null default false,
  is_simulated       boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (business_id, meta_ad_account_id)
);
create index if not exists ad_accounts_business_idx on public.ad_accounts (business_id);
create index if not exists ad_accounts_connection_idx on public.ad_accounts (connection_id);

-- =====================================================================
-- 6. facebook_pages
-- =====================================================================
create table if not exists public.facebook_pages (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  connection_id uuid not null references public.meta_connections (id) on delete cascade,
  meta_page_id  text not null check (meta_page_id ~ '^[0-9]+$'),
  name          text not null,
  category      text,
  picture_url   text,
  is_selected   boolean not null default false,
  is_simulated  boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (business_id, meta_page_id)
);
create index if not exists facebook_pages_business_idx on public.facebook_pages (business_id);
create index if not exists facebook_pages_connection_idx on public.facebook_pages (connection_id);

-- =====================================================================
-- 7. instagram_accounts — professional IG accounts linked to a Page
-- =====================================================================
create table if not exists public.instagram_accounts (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses (id) on delete cascade,
  page_id             uuid not null references public.facebook_pages (id) on delete cascade,
  meta_ig_user_id     text not null check (meta_ig_user_id ~ '^[0-9]+$'),
  username            text,
  profile_picture_url text,
  is_simulated        boolean not null default false,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (business_id, meta_ig_user_id)
);
create index if not exists instagram_accounts_business_idx on public.instagram_accounts (business_id);
create index if not exists instagram_accounts_page_idx on public.instagram_accounts (page_id);

-- =====================================================================
-- 8. uploaded_creatives — metadata for files in the private "creatives" bucket
-- =====================================================================
create table if not exists public.uploaded_creatives (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references public.businesses (id) on delete cascade,
  uploaded_by      uuid not null references auth.users (id) on delete cascade,
  storage_path     text not null unique,
  file_name        text not null check (char_length(file_name) between 1 and 200),
  mime_type        text not null check (mime_type in
                     ('video/mp4', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp')),
  media_type       public.media_type not null,
  file_size_bytes  bigint not null check (file_size_bytes > 0 and file_size_bytes <= 524288000),
  width            integer check (width is null or width > 0),
  height           integer check (height is null or height > 0),
  duration_seconds numeric(8, 2) check (duration_seconds is null or duration_seconds > 0),
  status           public.creative_status not null default 'uploaded',
  is_archived      boolean not null default false,
  meta_video_id    text,
  meta_image_hash  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- the file must live inside the business's own folder
  constraint creatives_path_matches_business
    check (split_part(storage_path, '/', 1) = business_id::text),
  constraint creatives_media_matches_mime
    check ((media_type = 'video' and mime_type like 'video/%')
        or (media_type = 'image' and mime_type like 'image/%'))
);
create index if not exists uploaded_creatives_business_idx
  on public.uploaded_creatives (business_id, created_at desc);

-- =====================================================================
-- 9. ai_analysis — one AI analysis run of a creative
-- =====================================================================
create table if not exists public.ai_analysis (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses (id) on delete cascade,
  creative_id       uuid not null references public.uploaded_creatives (id) on delete cascade,
  model             text not null,
  status            public.job_status not null default 'pending',
  result            jsonb,
  suitability_score smallint check (suitability_score between 0 and 100),
  tokens_used       integer check (tokens_used >= 0),
  error_message     text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists ai_analysis_business_idx on public.ai_analysis (business_id, created_at desc);
create index if not exists ai_analysis_creative_idx on public.ai_analysis (creative_id);

-- =====================================================================
-- 10. ai_campaign_recommendations — validated AI campaign configuration
-- =====================================================================
create table if not exists public.ai_campaign_recommendations (
  id                      uuid primary key default gen_random_uuid(),
  business_id             uuid not null references public.businesses (id) on delete cascade,
  creative_id             uuid references public.uploaded_creatives (id) on delete set null,
  analysis_id             uuid references public.ai_analysis (id) on delete set null,
  model                   text not null,
  input                   jsonb not null default '{}',
  recommendation          jsonb,
  validation_errors       jsonb not null default '[]',
  clarification_questions jsonb not null default '[]',
  status                  public.recommendation_status not null default 'draft',
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists ai_recs_business_idx
  on public.ai_campaign_recommendations (business_id, created_at desc);

-- =====================================================================
-- 11. campaigns
-- =====================================================================
create table if not exists public.campaigns (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid not null references public.businesses (id) on delete cascade,
  ad_account_id         uuid not null references public.ad_accounts (id) on delete restrict,
  recommendation_id     uuid references public.ai_campaign_recommendations (id) on delete set null,
  meta_campaign_id      text unique,
  name                  text not null check (char_length(name) between 1 and 200),
  objective             text not null,                 -- e.g. OUTCOME_TRAFFIC
  status                public.campaign_status not null default 'draft',
  meta_effective_status text,
  currency              char(3) not null,
  daily_budget_cents    bigint check (daily_budget_cents is null or daily_budget_cents > 0),
  lifetime_budget_cents bigint check (lifetime_budget_cents is null or lifetime_budget_cents > 0),
  max_spend_cents       bigint not null check (max_spend_cents > 0),
  start_time            timestamptz,
  end_time              timestamptz,
  is_autonomous         boolean not null default false,
  is_simulated          boolean not null default false,
  last_error            jsonb,
  published_at          timestamptz,
  created_by            uuid references auth.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint campaigns_one_budget_type
    check (not (daily_budget_cents is not null and lifetime_budget_cents is not null)),
  constraint campaigns_time_order
    check (end_time is null or start_time is null or end_time > start_time),
  constraint campaigns_lifetime_within_cap
    check (lifetime_budget_cents is null or lifetime_budget_cents <= max_spend_cents)
);
create index if not exists campaigns_business_idx on public.campaigns (business_id, created_at desc);
create index if not exists campaigns_status_idx on public.campaigns (status);
create index if not exists campaigns_ad_account_idx on public.campaigns (ad_account_id);

-- =====================================================================
-- 12. ad_sets
-- =====================================================================
create table if not exists public.ad_sets (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid not null references public.businesses (id) on delete cascade,
  campaign_id           uuid not null references public.campaigns (id) on delete cascade,
  meta_adset_id         text unique,
  name                  text not null,
  optimization_goal     text not null,     -- e.g. LINK_CLICKS
  billing_event         text not null default 'IMPRESSIONS',
  targeting             jsonb not null default '{}',
  placements            jsonb not null default '{}',
  daily_budget_cents    bigint check (daily_budget_cents is null or daily_budget_cents > 0),
  lifetime_budget_cents bigint check (lifetime_budget_cents is null or lifetime_budget_cents > 0),
  status                public.campaign_status not null default 'draft',
  meta_effective_status text,
  start_time            timestamptz,
  end_time              timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists ad_sets_campaign_idx on public.ad_sets (campaign_id);
create index if not exists ad_sets_business_idx on public.ad_sets (business_id);

-- =====================================================================
-- 13. advertisements
-- =====================================================================
create table if not exists public.advertisements (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses (id) on delete cascade,
  ad_set_id         uuid not null references public.ad_sets (id) on delete cascade,
  creative_id       uuid references public.uploaded_creatives (id) on delete set null,
  meta_ad_id        text unique,
  meta_creative_id  text,
  name              text not null,
  primary_text      text check (char_length(primary_text) <= 2200),
  headline          text check (char_length(headline) <= 255),
  description       text check (char_length(description) <= 255),
  call_to_action    text,
  destination_url   text check (destination_url is null or destination_url ~* '^https://'),
  status            public.campaign_status not null default 'draft',
  review_status     text,         -- Meta effective_status e.g. PENDING_REVIEW / DISAPPROVED
  rejection_reasons jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists advertisements_adset_idx on public.advertisements (ad_set_id);
create index if not exists advertisements_business_idx on public.advertisements (business_id);

-- =====================================================================
-- 14. campaign_performance — daily insights snapshots
-- =====================================================================
create table if not exists public.campaign_performance (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references public.businesses (id) on delete cascade,
  campaign_id     uuid not null references public.campaigns (id) on delete cascade,
  level           text not null check (level in ('campaign', 'adset', 'ad')),
  entity_meta_id  text not null,
  date_start      date not null,
  impressions     bigint not null default 0 check (impressions >= 0),
  reach           bigint not null default 0 check (reach >= 0),
  clicks          bigint not null default 0 check (clicks >= 0),
  ctr             numeric(8, 4),
  cpc             numeric(14, 4),
  cpm             numeric(14, 4),
  spend           numeric(14, 2) not null default 0 check (spend >= 0),
  leads           integer not null default 0,
  conversions     integer not null default 0,
  cost_per_result numeric(14, 4),
  roas            numeric(10, 4),
  raw             jsonb,
  is_simulated    boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (campaign_id, level, entity_meta_id, date_start)
);
create index if not exists perf_business_date_idx on public.campaign_performance (business_id, date_start desc);

-- =====================================================================
-- 15. optimization_rules — customer-approved guard rails (one per business)
-- =====================================================================
create table if not exists public.optimization_rules (
  id                               uuid primary key default gen_random_uuid(),
  business_id                      uuid not null unique references public.businesses (id) on delete cascade,
  autonomous_publishing_enabled    boolean not null default false,
  autonomous_optimization_enabled  boolean not null default false,
  publishing_acknowledged_at       timestamptz,
  currency                         char(3) not null default 'USD',
  max_daily_budget_cents           bigint check (max_daily_budget_cents is null or max_daily_budget_cents > 0),
  max_lifetime_budget_cents        bigint check (max_lifetime_budget_cents is null or max_lifetime_budget_cents > 0),
  max_monthly_spend_cents          bigint check (max_monthly_spend_cents is null or max_monthly_spend_cents > 0),
  max_budget_increase_pct          smallint not null default 20 check (max_budget_increase_pct between 0 and 100),
  min_impressions_before_change    integer not null default 1000 check (min_impressions_before_change >= 0),
  min_days_before_change           smallint not null default 3 check (min_days_before_change between 0 and 60),
  min_hours_between_changes        smallint not null default 24 check (min_hours_between_changes between 1 and 720),
  pause_if_ctr_below_pct           numeric(6, 3) check (pause_if_ctr_below_pct is null or pause_if_ctr_below_pct >= 0),
  pause_if_cost_per_result_above_cents bigint check (pause_if_cost_per_result_above_cents is null
                                                     or pause_if_cost_per_result_above_cents > 0),
  created_at                       timestamptz not null default now(),
  updated_at                       timestamptz not null default now(),
  -- Autonomous publishing is impossible without explicit spending limits.
  constraint rules_publishing_requires_limits check (
    not autonomous_publishing_enabled
    or (max_daily_budget_cents is not null
        and max_monthly_spend_cents is not null
        and publishing_acknowledged_at is not null)
  ),
  constraint rules_daily_le_monthly check (
    max_daily_budget_cents is null or max_monthly_spend_cents is null
    or max_daily_budget_cents <= max_monthly_spend_cents
  )
);

-- =====================================================================
-- 16. optimization_logs — every automatic (or proposed) change
-- =====================================================================
create table if not exists public.optimization_logs (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.businesses (id) on delete cascade,
  campaign_id    uuid references public.campaigns (id) on delete set null,
  action         text not null check (action in
                   ('increase_budget', 'decrease_budget', 'pause', 'resume',
                    'pause_ad', 'recommendation_only', 'skipped')),
  entity_type    text not null check (entity_type in ('campaign', 'adset', 'ad')),
  entity_meta_id text,
  before_state   jsonb,
  after_state    jsonb,
  reason         text not null,
  ai_rationale   text,
  executed       boolean not null default false,
  is_simulated   boolean not null default false,
  error_message  text,
  created_at     timestamptz not null default now()
);
create index if not exists opt_logs_business_idx on public.optimization_logs (business_id, created_at desc);
create index if not exists opt_logs_campaign_idx on public.optimization_logs (campaign_id, created_at desc);

-- =====================================================================
-- 17. subscriptions — one per business
-- =====================================================================
create table if not exists public.subscriptions (
  id                       uuid primary key default gen_random_uuid(),
  business_id              uuid not null unique references public.businesses (id) on delete cascade,
  plan                     public.plan_tier not null default 'trial',
  status                   public.subscription_status not null default 'trialing',
  provider                 text,              -- e.g. 'stripe', 'paddle'
  provider_customer_id     text,
  provider_subscription_id text unique,
  trial_ends_at            timestamptz,
  current_period_start     timestamptz,
  current_period_end       timestamptz,
  cancel_at_period_end     boolean not null default false,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

-- =====================================================================
-- 18. payments — provider references only. NEVER card data.
-- =====================================================================
create table if not exists public.payments (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses (id) on delete cascade,
  subscription_id     uuid references public.subscriptions (id) on delete set null,
  provider            text not null,
  provider_payment_id text not null unique,
  amount_cents        bigint not null check (amount_cents >= 0),
  currency            char(3) not null,
  status              text not null check (status in ('succeeded', 'pending', 'failed', 'refunded')),
  receipt_url         text,
  paid_at             timestamptz,
  created_at          timestamptz not null default now()
);
create index if not exists payments_business_idx on public.payments (business_id, created_at desc);

-- =====================================================================
-- 19. notifications
-- =====================================================================
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  business_id uuid references public.businesses (id) on delete cascade,
  type        text not null check (type in ('info', 'success', 'warning', 'error')),
  title       text not null check (char_length(title) <= 200),
  body        text check (char_length(body) <= 2000),
  link        text,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

-- =====================================================================
-- 20. audit_logs — append-only
-- =====================================================================
create table if not exists public.audit_logs (
  id          bigint generated always as identity primary key,
  actor_id    uuid references auth.users (id) on delete set null,
  actor_type  text not null default 'user' check (actor_type in ('user', 'system', 'ai', 'admin')),
  business_id uuid references public.businesses (id) on delete set null,
  action      text not null,
  entity_type text,
  entity_id   text,
  metadata    jsonb not null default '{}',
  ip_address  text,
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index if not exists audit_logs_business_idx on public.audit_logs (business_id, created_at desc);
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);

-- =====================================================================
-- 21. system_settings — key/value configuration
-- =====================================================================
create table if not exists public.system_settings (
  key         text primary key check (key ~ '^[a-z0-9_.]+$'),
  value       jsonb not null,
  description text,
  is_public   boolean not null default false,
  updated_by  uuid references auth.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

-- =====================================================================
-- Supporting tables (server-only)
-- =====================================================================
-- OAuth CSRF state for the Meta login flow.
create table if not exists public.oauth_states (
  id          uuid primary key default gen_random_uuid(),
  state       text not null unique check (char_length(state) >= 32),
  user_id     uuid not null references auth.users (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists oauth_states_expires_idx on public.oauth_states (expires_at);

-- Fixed-window rate limiting counters used by Edge Functions.
create table if not exists public.api_rate_limits (
  bucket       text not null,
  window_start timestamptz not null,
  hits         integer not null default 0,
  primary key (bucket, window_start)
);

-- ---------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'profiles', 'businesses', 'meta_connections', 'ad_accounts', 'facebook_pages',
    'instagram_accounts', 'uploaded_creatives', 'ai_analysis', 'ai_campaign_recommendations',
    'campaigns', 'ad_sets', 'advertisements', 'campaign_performance', 'optimization_rules',
    'subscriptions', 'system_settings'
  ] loop
    execute format('drop trigger if exists trg_%1$s_updated_at on public.%1$I', t);
    execute format(
      'create trigger trg_%1$s_updated_at before update on public.%1$I
         for each row execute function public.set_updated_at()', t);
  end loop;
end $$;
