-- =====================================================================
-- AI Ads Manager — Migration 0007: Phase 5 (teams, billing, contact)
-- Run after 0006. Safe to re-run.
--
-- Team roles (per business):
--   owner  – everything, incl. billing and team
--   admin  – everything except billing and team management
--   editor – creatives, AI analysis, campaigns (always within the owner's limits)
--   viewer – read only
-- =====================================================================

-- ---------------------------------------------------------------------
-- Team membership
-- ---------------------------------------------------------------------
create table if not exists public.business_members (
  business_id uuid not null references public.businesses (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  role        text not null check (role in ('owner', 'admin', 'editor', 'viewer')),
  invited_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (business_id, user_id)
);
create index if not exists business_members_user_idx on public.business_members (user_id);
-- exactly one owner per business
create unique index if not exists business_members_one_owner on public.business_members (business_id) where role = 'owner';

-- Existing owners become members.
insert into public.business_members (business_id, user_id, role)
select id, owner_id, 'owner' from public.businesses
on conflict (business_id, user_id) do nothing;

create table if not exists public.business_invitations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  email       text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role        text not null check (role in ('admin', 'editor', 'viewer')),
  token_hash  text not null unique,          -- SHA-256 of the invite token; the token itself is never stored
  invited_by  uuid references auth.users (id) on delete set null,
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists business_invitations_business_idx on public.business_invitations (business_id);

-- ---------------------------------------------------------------------
-- Role helpers (SECURITY DEFINER, pinned search_path)
-- ---------------------------------------------------------------------
create or replace function public.business_role_rank(p_business_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case role when 'owner' then 4 when 'admin' then 3 when 'editor' then 2 when 'viewer' then 1 else 0 end
      from public.business_members
     where business_id = p_business_id and user_id = auth.uid()
  ), 0);
$$;

create or replace function public.has_business_role(p_business_id uuid, p_min_role text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.business_role_rank(p_business_id) >=
    case p_min_role when 'owner' then 4 when 'admin' then 3 when 'editor' then 2 else 1 end;
$$;

-- owns_business now means "is a member of" (any role) — used by every SELECT policy.
create or replace function public.owns_business(p_business_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.business_members where business_id = p_business_id and user_id = auth.uid()
  );
$$;

-- Storage writes need editor+ on the business folder.
create or replace function public.can_write_business_path(p_object_name text)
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
  return public.has_business_role(v_folder::uuid, 'editor');
end;
$$;

-- ---------------------------------------------------------------------
-- Policy updates for roles
-- ---------------------------------------------------------------------
drop policy if exists businesses_select on public.businesses;
create policy businesses_select on public.businesses
  for select to authenticated
  using (public.owns_business(id) or public.is_admin());

drop policy if exists businesses_update_own on public.businesses;
create policy businesses_update_own on public.businesses
  for update to authenticated
  using (public.has_business_role(id, 'admin')) with check (public.has_business_role(id, 'admin'));

drop policy if exists ad_accounts_update_own on public.ad_accounts;
create policy ad_accounts_update_own on public.ad_accounts
  for update to authenticated
  using (public.has_business_role(business_id, 'admin')) with check (public.has_business_role(business_id, 'admin'));

drop policy if exists facebook_pages_update_own on public.facebook_pages;
create policy facebook_pages_update_own on public.facebook_pages
  for update to authenticated
  using (public.has_business_role(business_id, 'admin')) with check (public.has_business_role(business_id, 'admin'));

drop policy if exists optimization_rules_update_own on public.optimization_rules;
create policy optimization_rules_update_own on public.optimization_rules
  for update to authenticated
  using (public.has_business_role(business_id, 'admin')) with check (public.has_business_role(business_id, 'admin'));

drop policy if exists creatives_insert_own on public.uploaded_creatives;
create policy creatives_insert_own on public.uploaded_creatives
  for insert to authenticated
  with check (public.has_business_role(business_id, 'editor') and uploaded_by = auth.uid() and status = 'uploaded');

drop policy if exists creatives_update_own on public.uploaded_creatives;
create policy creatives_update_own on public.uploaded_creatives
  for update to authenticated
  using (public.has_business_role(business_id, 'editor')) with check (public.has_business_role(business_id, 'editor'));

drop policy if exists creatives_delete_own on public.uploaded_creatives;
create policy creatives_delete_own on public.uploaded_creatives
  for delete to authenticated
  using (public.has_business_role(business_id, 'editor'));

drop policy if exists "creatives_insert_own" on storage.objects;
create policy "creatives_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'creatives' and public.can_write_business_path(name));

drop policy if exists "creatives_delete_own" on storage.objects;
create policy "creatives_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'creatives' and public.can_write_business_path(name));

-- Billing history: owner + admin only.
drop policy if exists subscriptions_select on public.subscriptions;
create policy subscriptions_select on public.subscriptions
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());   -- plan name is needed by every member's UI
drop policy if exists payments_select on public.payments;
create policy payments_select on public.payments
  for select to authenticated
  using (public.has_business_role(business_id, 'admin') or public.is_admin());

-- Team tables
alter table public.business_members enable row level security;
alter table public.business_invitations enable row level security;
revoke insert, update, delete on public.business_members from authenticated;
revoke insert, update, delete on public.business_invitations from authenticated;
revoke all on public.business_members, public.business_invitations from anon;

drop policy if exists business_members_select on public.business_members;
create policy business_members_select on public.business_members
  for select to authenticated
  using (public.owns_business(business_id) or public.is_admin());

drop policy if exists business_invitations_select on public.business_invitations;
create policy business_invitations_select on public.business_invitations
  for select to authenticated
  using (public.has_business_role(business_id, 'admin') or public.is_admin());
revoke select on public.business_invitations from authenticated;
grant select (id, business_id, email, role, invited_by, expires_at, accepted_at, revoked_at, created_at)
  on public.business_invitations to authenticated;   -- never the token hash

-- New users: also create the owner membership.
create or replace function public.add_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.business_members (business_id, user_id, role)
  values (new.id, new.owner_id, 'owner')
  on conflict (business_id, user_id) do update set role = 'owner';
  return new;
end;
$$;
drop trigger if exists trg_business_owner_member on public.businesses;
create trigger trg_business_owner_member
  after insert on public.businesses
  for each row execute function public.add_owner_membership();

-- ---------------------------------------------------------------------
-- Billing
-- ---------------------------------------------------------------------
create table if not exists public.payment_orders (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses (id) on delete cascade,
  user_id       uuid references auth.users (id) on delete set null,
  plan          public.plan_tier not null check (plan <> 'trial'),
  period        text not null check (period in ('monthly', 'yearly')),
  provider      text not null check (provider in ('stripe', 'paypal', 'qicard', 'fib', 'zaincash', 'bank_transfer', 'simulated')),
  amount        numeric(14, 2) not null check (amount > 0),
  currency      char(3) not null,
  status        text not null default 'pending'
                  check (status in ('pending', 'awaiting_confirmation', 'paid', 'failed', 'canceled', 'expired')),
  provider_ref  text,
  checkout_url  text,
  provider_data jsonb not null default '{}',
  expires_at    timestamptz,
  paid_at       timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists payment_orders_provider_ref_idx on public.payment_orders (provider, provider_ref) where provider_ref is not null;
create index if not exists payment_orders_business_idx on public.payment_orders (business_id, created_at desc);
create index if not exists payment_orders_status_idx on public.payment_orders (status) where status in ('pending', 'awaiting_confirmation');

drop trigger if exists trg_payment_orders_updated_at on public.payment_orders;
create trigger trg_payment_orders_updated_at before update on public.payment_orders
  for each row execute function public.set_updated_at();

alter table public.payment_orders enable row level security;
revoke all on public.payment_orders from anon;
revoke insert, update, delete on public.payment_orders from authenticated;
drop policy if exists payment_orders_select on public.payment_orders;
create policy payment_orders_select on public.payment_orders
  for select to authenticated
  using (public.has_business_role(business_id, 'admin') or public.is_admin());

/**
 * Marks an order paid and extends the subscription — atomically and idempotently
 * (a webhook and a browser return may both confirm the same payment).
 * Same plan → extends from the current end date; different plan → starts now.
 */
create or replace function public.activate_order(p_order_id uuid, p_provider_payment_id text, p_raw jsonb default '{}')
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  o public.payment_orders;
  s public.subscriptions;
  v_start timestamptz;
  v_end timestamptz;
  v_locale text;
begin
  select * into o from public.payment_orders where id = p_order_id for update;
  if not found then raise exception 'order not found'; end if;
  if o.status = 'paid' then return false; end if;
  -- A late confirmation for an expired/canceled order still counts: the customer paid.

  select * into s from public.subscriptions where business_id = o.business_id for update;
  v_start := now();
  if found and s.status = 'active' and s.plan = o.plan and s.current_period_end > now() then
    v_start := s.current_period_end;
  end if;
  v_end := v_start + case o.period when 'yearly' then interval '1 year' else interval '1 month' end;

  update public.payment_orders set status = 'paid', paid_at = now(),
         provider_data = provider_data || coalesce(p_raw, '{}')
   where id = o.id;

  insert into public.subscriptions (business_id, plan, status, provider, current_period_start, current_period_end)
  values (o.business_id, o.plan, 'active', o.provider, v_start, v_end)
  on conflict (business_id) do update
    set plan = excluded.plan, status = 'active', provider = excluded.provider,
        current_period_start = case when public.subscriptions.plan = excluded.plan and public.subscriptions.status = 'active'
                                    then public.subscriptions.current_period_start else excluded.current_period_start end,
        current_period_end = excluded.current_period_end, cancel_at_period_end = false;

  insert into public.payments (business_id, subscription_id, provider, provider_payment_id, amount_cents, currency, status, paid_at)
  select o.business_id, sub.id, o.provider, coalesce(nullif(p_provider_payment_id, ''), o.id::text),
         round(o.amount * 100)::bigint, o.currency, 'succeeded', now()
    from public.subscriptions sub where sub.business_id = o.business_id
  on conflict (provider_payment_id) do nothing;

  select locale into v_locale from public.profiles where id = o.user_id;
  if o.user_id is not null then
    insert into public.notifications (user_id, business_id, type, title, body, link)
    values (o.user_id, o.business_id, 'success',
      case when v_locale = 'ar' then 'تم تفعيل اشتراكك' else 'Your subscription is active' end,
      case when v_locale = 'ar' then 'شكرًا لك! صالح حتى ' || to_char(v_end, 'YYYY-MM-DD') || '.'
           else 'Thank you! Valid until ' || to_char(v_end, 'YYYY-MM-DD') || '.' end,
      '/dashboard/billing.html');
  end if;

  insert into public.audit_logs (actor_id, actor_type, business_id, action, entity_type, entity_id, metadata)
  values (o.user_id, 'system', o.business_id, 'billing.order_paid', 'payment_order', o.id::text,
          jsonb_build_object('plan', o.plan, 'period', o.period, 'provider', o.provider, 'amount', o.amount, 'currency', o.currency, 'until', v_end));
  return true;
end;
$$;
revoke all on function public.activate_order(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.activate_order(uuid, text, jsonb) to service_role;

/** Daily: expire ended subscriptions/trials, stale orders, and send renewal reminders. */
create or replace function public.billing_housekeeping()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expired int;
  v_orders int;
  v_reminders int;
begin
  update public.subscriptions set status = 'expired'
   where (status = 'active' and current_period_end < now())
      or (status = 'trialing' and trial_ends_at < now());
  get diagnostics v_expired = row_count;

  update public.payment_orders set status = 'expired'
   where status = 'pending' and created_at < now() - interval '24 hours';
  get diagnostics v_orders = row_count;

  insert into public.notifications (user_id, business_id, type, title, body, link)
  select b.owner_id, s.business_id, 'warning',
         case when p.locale = 'ar' then 'اشتراكك ينتهي قريبًا' else 'Your subscription ends soon' end,
         case when p.locale = 'ar' then 'ينتهي في ' || to_char(coalesce(s.current_period_end, s.trial_ends_at), 'YYYY-MM-DD') || '. جدّد لمواصلة النشر والتحسين التلقائي.'
              else 'It ends on ' || to_char(coalesce(s.current_period_end, s.trial_ends_at), 'YYYY-MM-DD') || '. Renew to keep publishing and optimization running.' end,
         '/dashboard/billing.html'
    from public.subscriptions s
    join public.businesses b on b.id = s.business_id
    left join public.profiles p on p.id = b.owner_id
   where ((s.status = 'active' and s.current_period_end between now() and now() + interval '3 days')
       or (s.status = 'trialing' and s.trial_ends_at between now() and now() + interval '3 days'))
     and not exists (select 1 from public.notifications n
                      where n.business_id = s.business_id and n.link = '/dashboard/billing.html'
                        and n.type = 'warning' and n.created_at > now() - interval '2 days');
  get diagnostics v_reminders = row_count;

  return jsonb_build_object('expired_subscriptions', v_expired, 'expired_orders', v_orders, 'reminders', v_reminders);
end;
$$;
revoke all on function public.billing_housekeeping() from public, anon, authenticated;

-- Prices (USD for Stripe/PayPal, IQD for Iraqi gateways) + billing configuration.
update public.system_settings
   set value = jsonb_set(jsonb_set(jsonb_set(jsonb_set(value,
         '{starter,price_iqd}', '38000'), '{professional,price_iqd}', '104000'),
         '{business,price_iqd}', '260000'), '{agency,price_iqd}', '650000')
 where key = 'plan_limits' and not (value -> 'starter' ? 'price_iqd');

insert into public.system_settings (key, value, description, is_public) values
(
  'billing',
  '{
    "providers": {"qicard": true, "fib": true, "zaincash": true, "stripe": true, "paypal": true, "bank_transfer": true},
    "yearly_months_charged": 10,
    "bank_transfer": {
      "en": "Transfer the amount to: [BANK NAME], account name [COMPANY], IBAN [IQ00 0000 0000 0000 0000 000]. Put the reference code in the transfer note.",
      "ar": "حوّل المبلغ إلى: [اسم المصرف]، اسم الحساب [الشركة]، رقم IBAN ‏[IQ00 0000 0000 0000 0000 000]. اكتب رمز المرجع في ملاحظة التحويل."
    }
  }'::jsonb,
  'Which payment methods are offered (each also needs its secrets), yearly pricing, bank details.',
  true
)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Contact messages (written by the contact Edge Function only)
-- ---------------------------------------------------------------------
create table if not exists public.contact_messages (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 120),
  email      text not null check (char_length(email) <= 254),
  subject    text check (char_length(subject) <= 200),
  message    text not null check (char_length(message) between 5 and 5000),
  locale     text,
  handled_at timestamptz,
  handled_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.contact_messages enable row level security;
revoke all on public.contact_messages from anon;
revoke insert, delete on public.contact_messages from authenticated;
drop policy if exists contact_messages_admin on public.contact_messages;
create policy contact_messages_admin on public.contact_messages
  for select to authenticated using (public.is_admin());
drop policy if exists contact_messages_admin_update on public.contact_messages;
create policy contact_messages_admin_update on public.contact_messages
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------
-- Admin reporting helper: AI usage per business for a month
-- ---------------------------------------------------------------------
create or replace function public.admin_ai_usage(p_month date)
returns table (business_id uuid, business_name text, plan text, analyses bigint, recommendations bigint,
               optimizations bigint, tokens bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
  select b.id, b.name, s.plan::text,
         (select count(*) from public.ai_analysis a where a.business_id = b.id and date_trunc('month', a.created_at) = date_trunc('month', p_month::timestamptz)),
         (select count(*) from public.ai_campaign_recommendations r where r.business_id = b.id and date_trunc('month', r.created_at) = date_trunc('month', p_month::timestamptz)),
         (select count(*) from public.optimization_logs l where l.business_id = b.id and l.state in ('executed', 'applied', 'proposed') and date_trunc('month', l.created_at) = date_trunc('month', p_month::timestamptz)),
         (select coalesce(sum(a.tokens_used), 0) from public.ai_analysis a where a.business_id = b.id and date_trunc('month', a.created_at) = date_trunc('month', p_month::timestamptz))::bigint
    from public.businesses b
    left join public.subscriptions s on s.business_id = b.id
   order by 4 desc, 2;
end;
$$;
revoke all on function public.admin_ai_usage(date) from anon;

-- ---------------------------------------------------------------------
-- Audit every change to system settings (admins edit them through RLS).
-- ---------------------------------------------------------------------
create or replace function public.audit_system_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_by := auth.uid();
  insert into public.audit_logs (actor_id, actor_type, action, entity_type, entity_id, metadata)
  values (auth.uid(), 'admin', 'settings.' || lower(tg_op), 'system_setting', new.key,
          jsonb_build_object('before', case when tg_op = 'UPDATE' then old.value end, 'after', new.value));
  return new;
end;
$$;
drop trigger if exists trg_system_settings_audit on public.system_settings;
create trigger trg_system_settings_audit
  before insert or update on public.system_settings
  for each row execute function public.audit_system_settings();
