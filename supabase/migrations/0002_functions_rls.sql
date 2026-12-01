-- =====================================================================
-- AI Ads Manager — Migration 0002: Helper functions, triggers and RLS
-- Run after 0001_core_schema.sql
-- =====================================================================

-- ---------------------------------------------------------------------
-- Authorization helpers (SECURITY DEFINER so they can read user_roles /
-- businesses without recursive RLS evaluation). search_path is pinned.
-- ---------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role in ('admin', 'super_admin')
  );
$$;

create or replace function public.owns_business(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.businesses
    where id = p_business_id and owner_id = auth.uid()
  );
$$;

-- Used by storage policies: first folder of the object path is the business id.
create or replace function public.owns_business_path(p_object_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_folder text := split_part(p_object_name, '/', 1);
begin
  if v_folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return public.owns_business(v_folder::uuid);
end;
$$;

-- ---------------------------------------------------------------------
-- Plan limits (read from system_settings.plan_limits)
-- ---------------------------------------------------------------------
create or replace function public.get_plan_limits(p_business_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select s.value -> sub.plan::text
       from public.subscriptions sub
       join public.system_settings s on s.key = 'plan_limits'
      where sub.business_id = p_business_id
        and sub.status in ('trialing', 'active', 'past_due')),
    (select value -> 'trial' from public.system_settings where key = 'plan_limits'),
    '{}'::jsonb
  );
$$;

-- Usage snapshot for dashboard (customer may only ask about own business).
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
      (select count(*) from public.uploaded_creatives where business_id = p_business_id and not is_archived)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Enforce "connected advertising accounts" plan limit at the DB level.
-- ---------------------------------------------------------------------
create or replace function public.enforce_ad_account_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer;
  v_count integer;
begin
  if new.is_selected and (tg_op = 'INSERT' or not old.is_selected) then
    v_limit := coalesce((public.get_plan_limits(new.business_id) ->> 'ad_accounts')::int, 1);
    select count(*) into v_count
      from public.ad_accounts
     where business_id = new.business_id and is_selected and id <> new.id;
    if v_count >= v_limit then
      -- Stable machine-readable message; the browser translates it (en/ar).
      raise exception 'plan_limit_ad_accounts:%', v_limit
        using errcode = 'P0001', hint = 'Upgrade your plan to select more ad accounts.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_ad_accounts_limit on public.ad_accounts;
create trigger trg_ad_accounts_limit
  before insert or update of is_selected on public.ad_accounts
  for each row execute function public.enforce_ad_account_limit();

-- ---------------------------------------------------------------------
-- Audit: record every change to optimization rules (budget guard rails)
-- ---------------------------------------------------------------------
create or replace function public.audit_optimization_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.audit_logs (actor_id, actor_type, business_id, action, entity_type, entity_id, metadata)
  values (
    auth.uid(),
    case when auth.uid() is null then 'system' else 'user' end,
    new.business_id,
    'optimization_rules.updated',
    'optimization_rules',
    new.id::text,
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(new))
  );
  return new;
end;
$$;

drop trigger if exists trg_optimization_rules_audit on public.optimization_rules;
create trigger trg_optimization_rules_audit
  after update on public.optimization_rules
  for each row execute function public.audit_optimization_rules();

-- Rules currency follows the business default currency on insert.
create or replace function public.rules_default_currency()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select default_currency into new.currency from public.businesses where id = new.business_id;
  return new;
end;
$$;

drop trigger if exists trg_rules_currency on public.optimization_rules;
create trigger trg_rules_currency
  before insert on public.optimization_rules
  for each row execute function public.rules_default_currency();

-- Keep the rules currency aligned when the business changes its default currency.
create or replace function public.sync_rules_currency()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.default_currency is distinct from old.default_currency then
    update public.optimization_rules set currency = new.default_currency where business_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_business_currency on public.businesses;
create trigger trg_business_currency
  after update of default_currency on public.businesses
  for each row execute function public.sync_rules_currency();

-- ---------------------------------------------------------------------
-- New user bootstrap: profile, role, business, trial, default rules
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_business_id uuid;
  v_name text := nullif(trim(new.raw_user_meta_data ->> 'full_name'), '');
  v_locale text := case when new.raw_user_meta_data ->> 'locale' = 'ar' then 'ar' else 'en' end;
  v_business text := coalesce(nullif(trim(new.raw_user_meta_data ->> 'business_name'), ''),
                              case when v_locale = 'ar' then 'نشاطي التجاري' else 'My Business' end);
begin
  insert into public.profiles (id, email, full_name, locale)
  values (new.id, new.email, left(v_name, 120), v_locale);

  insert into public.user_roles (user_id, role) values (new.id, 'customer');

  insert into public.businesses (owner_id, name)
  values (new.id, left(v_business, 120))
  returning id into v_business_id;

  insert into public.subscriptions (business_id, plan, status, trial_ends_at)
  values (v_business_id, 'trial', 'trialing', now() + interval '14 days');

  insert into public.optimization_rules (business_id) values (v_business_id);

  insert into public.notifications (user_id, business_id, type, title, body, link)
  values (new.id, v_business_id, 'info',
          case when v_locale = 'ar' then 'مرحبًا بك في مدير الإعلانات الذكي' else 'Welcome to AI Ads Manager' end,
          case when v_locale = 'ar' then 'ابدأ بربط حساب فيسبوك وتحديد حدود الإنفاق.'
               else 'Start by connecting your Facebook account and setting your spending limits.' end,
          '/dashboard/connected-accounts.html');

  insert into public.audit_logs (actor_id, actor_type, business_id, action, entity_type, entity_id)
  values (new.id, 'user', v_business_id, 'user.registered', 'user', new.id::text);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep profile email in sync when the auth email changes.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email is distinct from old.email then
    update public.profiles set email = new.email where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.handle_user_email_change();

-- ---------------------------------------------------------------------
-- Rate limiting (called only by Edge Functions with the service role)
-- Returns true when the request is allowed.
-- ---------------------------------------------------------------------
create or replace function public.hit_rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz :=
    to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_hits integer;
begin
  insert into public.api_rate_limits (bucket, window_start, hits)
  values (p_bucket, v_window, 1)
  on conflict (bucket, window_start) do update set hits = public.api_rate_limits.hits + 1
  returning hits into v_hits;

  -- opportunistic cleanup of old windows
  if random() < 0.01 then
    delete from public.api_rate_limits where window_start < now() - interval '1 day';
    delete from public.oauth_states where expires_at < now() - interval '1 day';
  end if;

  return v_hits <= p_limit;
end;
$$;

revoke all on function public.hit_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text, integer, integer) to service_role;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.get_plan_limits(uuid) from anon;
revoke all on function public.get_business_usage(uuid) from anon;

-- =====================================================================
-- ROW LEVEL SECURITY
-- =====================================================================
alter table public.profiles                    enable row level security;
alter table public.businesses                  enable row level security;
alter table public.user_roles                  enable row level security;
alter table public.meta_connections            enable row level security;
alter table public.ad_accounts                 enable row level security;
alter table public.facebook_pages              enable row level security;
alter table public.instagram_accounts          enable row level security;
alter table public.uploaded_creatives          enable row level security;
alter table public.ai_analysis                 enable row level security;
alter table public.ai_campaign_recommendations enable row level security;
alter table public.campaigns                   enable row level security;
alter table public.ad_sets                     enable row level security;
alter table public.advertisements              enable row level security;
alter table public.campaign_performance        enable row level security;
alter table public.optimization_rules          enable row level security;
alter table public.optimization_logs           enable row level security;
alter table public.subscriptions               enable row level security;
alter table public.payments                    enable row level security;
alter table public.notifications               enable row level security;
alter table public.audit_logs                  enable row level security;
alter table public.system_settings             enable row level security;
alter table public.oauth_states                enable row level security;  -- no policies: service role only
alter table public.api_rate_limits             enable row level security;  -- no policies: service role only

-- Anonymous visitors get nothing except public settings.
revoke all on all tables in schema public from anon;
grant select on public.system_settings to anon;

-- ---------------- profiles ----------------
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists profiles_admin_update on public.profiles;
create policy profiles_admin_update on public.profiles
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

revoke update on public.profiles from authenticated;
grant update (full_name, avatar_url, timezone, locale) on public.profiles to authenticated;
-- admins change suspension via the admin Edge Function (service role).

-- ---------------- businesses ----------------
drop policy if exists businesses_select on public.businesses;
create policy businesses_select on public.businesses
  for select to authenticated
  using (owner_id = auth.uid() or public.is_admin());

drop policy if exists businesses_update_own on public.businesses;
create policy businesses_update_own on public.businesses
  for update to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

revoke insert, delete on public.businesses from authenticated;
revoke update on public.businesses from authenticated;
grant update (name, category, website, description, target_customers, country_code, city, default_currency)
  on public.businesses to authenticated;

-- ---------------- user_roles (read only for customers) ----------------
drop policy if exists user_roles_select on public.user_roles;
create policy user_roles_select on public.user_roles
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
revoke insert, update, delete on public.user_roles from authenticated;

-- ---------------- meta_connections (token columns never readable) ----------------
drop policy if exists meta_connections_select on public.meta_connections;
create policy meta_connections_select on public.meta_connections
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());

revoke all on public.meta_connections from authenticated;
grant select (id, business_id, user_id, meta_user_id, meta_user_name, token_expires_at, scopes,
              status, is_simulated, last_synced_at, last_error, created_at, updated_at)
  on public.meta_connections to authenticated;

-- ---------------- ad_accounts / pages / instagram ----------------
drop policy if exists ad_accounts_select on public.ad_accounts;
create policy ad_accounts_select on public.ad_accounts
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());

drop policy if exists ad_accounts_update_own on public.ad_accounts;
create policy ad_accounts_update_own on public.ad_accounts
  for update to authenticated
  using (public.owns_business(business_id)) with check (public.owns_business(business_id));

revoke insert, update, delete on public.ad_accounts from authenticated;
grant update (is_selected) on public.ad_accounts to authenticated;

drop policy if exists facebook_pages_select on public.facebook_pages;
create policy facebook_pages_select on public.facebook_pages
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());

drop policy if exists facebook_pages_update_own on public.facebook_pages;
create policy facebook_pages_update_own on public.facebook_pages
  for update to authenticated
  using (public.owns_business(business_id)) with check (public.owns_business(business_id));

revoke insert, update, delete on public.facebook_pages from authenticated;
grant update (is_selected) on public.facebook_pages to authenticated;

drop policy if exists instagram_accounts_select on public.instagram_accounts;
create policy instagram_accounts_select on public.instagram_accounts
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());
revoke insert, update, delete on public.instagram_accounts from authenticated;

-- ---------------- uploaded_creatives ----------------
drop policy if exists creatives_select on public.uploaded_creatives;
create policy creatives_select on public.uploaded_creatives
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());

drop policy if exists creatives_insert_own on public.uploaded_creatives;
create policy creatives_insert_own on public.uploaded_creatives
  for insert to authenticated
  with check (public.owns_business(business_id) and uploaded_by = auth.uid() and status = 'uploaded');

drop policy if exists creatives_update_own on public.uploaded_creatives;
create policy creatives_update_own on public.uploaded_creatives
  for update to authenticated
  using (public.owns_business(business_id)) with check (public.owns_business(business_id));

drop policy if exists creatives_delete_own on public.uploaded_creatives;
create policy creatives_delete_own on public.uploaded_creatives
  for delete to authenticated
  using (public.owns_business(business_id));

revoke update on public.uploaded_creatives from authenticated;
grant update (file_name, is_archived) on public.uploaded_creatives to authenticated;

-- ---------------- server-written, customer-readable tables ----------------
do $$
declare t text;
begin
  foreach t in array array[
    'ai_analysis', 'ai_campaign_recommendations', 'campaigns', 'ad_sets', 'advertisements',
    'campaign_performance', 'optimization_logs', 'subscriptions', 'payments', 'audit_logs'
  ] loop
    execute format('drop policy if exists %1$s_select on public.%1$I', t);
    execute format(
      'create policy %1$s_select on public.%1$I for select to authenticated
         using (public.owns_business(business_id) or public.is_admin())', t);
    execute format('revoke insert, update, delete on public.%1$I from authenticated', t);
  end loop;
end $$;

-- ---------------- optimization_rules ----------------
drop policy if exists optimization_rules_select on public.optimization_rules;
create policy optimization_rules_select on public.optimization_rules
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());

drop policy if exists optimization_rules_update_own on public.optimization_rules;
create policy optimization_rules_update_own on public.optimization_rules
  for update to authenticated
  using (public.owns_business(business_id)) with check (public.owns_business(business_id));

revoke insert, update, delete on public.optimization_rules from authenticated;
grant update (autonomous_publishing_enabled, autonomous_optimization_enabled, publishing_acknowledged_at,
              max_daily_budget_cents, max_lifetime_budget_cents, max_monthly_spend_cents,
              max_budget_increase_pct, min_impressions_before_change, min_days_before_change,
              min_hours_between_changes, pause_if_ctr_below_pct, pause_if_cost_per_result_above_cents)
  on public.optimization_rules to authenticated;

-- ---------------- notifications ----------------
drop policy if exists notifications_select_own on public.notifications;
create policy notifications_select_own on public.notifications
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists notifications_update_own on public.notifications;
create policy notifications_update_own on public.notifications
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists notifications_delete_own on public.notifications;
create policy notifications_delete_own on public.notifications
  for delete to authenticated
  using (user_id = auth.uid());

revoke insert, update on public.notifications from authenticated;
grant update (read_at) on public.notifications to authenticated;

-- ---------------- system_settings ----------------
drop policy if exists system_settings_public_read on public.system_settings;
create policy system_settings_public_read on public.system_settings
  for select to anon, authenticated
  using (is_public or public.is_admin());

drop policy if exists system_settings_admin_write on public.system_settings;
create policy system_settings_admin_write on public.system_settings
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------------- server-only tables ----------------
revoke all on public.oauth_states from authenticated;
revoke all on public.api_rate_limits from authenticated;
