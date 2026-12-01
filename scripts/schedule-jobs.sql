-- =====================================================================
-- AI Ads Manager — scheduled jobs (pg_cron + pg_net + Vault)
--
-- Run ONCE in Supabase → SQL Editor AFTER the Edge Functions are deployed.
-- Replace the two placeholders first:
--   <PROJECT_REF>  your project ref (https://<PROJECT_REF>.supabase.co)
--   <CRON_SECRET>  the same random value you set as the Edge Function secret CRON_SECRET
--                  (generate with:  openssl rand -hex 32)
--
-- Secrets live in Supabase Vault (encrypted), not in the job definitions.
-- This file is NOT a migration: never commit it with real values filled in.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Store URL + secret in Vault (re-running updates them).
do $$
begin
  if exists (select 1 from vault.secrets where name = 'ai_ads_project_url') then
    perform vault.update_secret((select id from vault.secrets where name = 'ai_ads_project_url'), 'https://<PROJECT_REF>.supabase.co');
  else
    perform vault.create_secret('https://<PROJECT_REF>.supabase.co', 'ai_ads_project_url');
  end if;
  if exists (select 1 from vault.secrets where name = 'ai_ads_cron_secret') then
    perform vault.update_secret((select id from vault.secrets where name = 'ai_ads_cron_secret'), '<CRON_SECRET>');
  else
    perform vault.create_secret('<CRON_SECRET>', 'ai_ads_cron_secret');
  end if;
end $$;

-- Helper that calls an Edge Function with the cron secret header.
create or replace function public.call_edge_function(p_name text, p_body jsonb)
returns bigint
language sql
security definer
set search_path = public
as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'ai_ads_project_url') || '/functions/v1/' || p_name,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'ai_ads_cron_secret')
    ),
    body := p_body,
    timeout_milliseconds := 120000
  );
$$;
revoke all on function public.call_edge_function(text, jsonb) from public, anon, authenticated;

-- Remove older versions of the jobs, then (re)create them.
select cron.unschedule(jobname) from cron.job
 where jobname in ('ai-ads-insights', 'ai-ads-optimization', 'ai-ads-cleanup');

-- 1) Pull performance + review status every 3 hours (minute 17 avoids the top-of-hour rush).
select cron.schedule('ai-ads-insights', '17 */3 * * *',
  $$ select public.call_edge_function('meta-insights', '{"action":"cron"}'::jsonb) $$);

-- 2) AI optimization every 6 hours. Each business's own "minimum hours between
--    changes" rule still applies inside the function.
select cron.schedule('ai-ads-optimization', '43 */6 * * *',
  $$ select public.call_edge_function('ai-optimization', '{"action":"cron"}'::jsonb) $$);

-- 3) Daily housekeeping.
select cron.schedule('ai-ads-cleanup', '5 2 * * *', $$
  delete from public.meta_webhook_events where received_at < now() - interval '30 days';
  delete from public.api_rate_limits where window_start < now() - interval '1 day';
  delete from public.oauth_states where expires_at < now() - interval '1 day';
  select public.billing_housekeeping();  -- expire ended plans/trials + stale orders, renewal reminders
$$);

-- Check:   select jobname, schedule, active from cron.job;
-- History: select * from cron.job_run_details order by start_time desc limit 20;
-- HTTP:    select id, status_code, left(content::text, 200) from net._http_response order by id desc limit 20;
