-- =====================================================================
-- AI Ads Manager — Migration 0004: Default system settings
-- Run after 0003_storage.sql. Safe to re-run (upserts).
-- =====================================================================

insert into public.system_settings (key, value, description, is_public) values
(
  'plan_limits',
  '{
    "trial":        {"label": "Free trial",   "price_usd": 0,   "ad_accounts": 1,  "campaigns": 2,   "ai_analyses": 10,   "optimizations": 20,    "users": 1},
    "starter":      {"label": "Starter",      "price_usd": 29,  "ad_accounts": 1,  "campaigns": 10,  "ai_analyses": 50,   "optimizations": 200,   "users": 1},
    "professional": {"label": "Professional", "price_usd": 79,  "ad_accounts": 3,  "campaigns": 50,  "ai_analyses": 250,  "optimizations": 1000,  "users": 3},
    "business":     {"label": "Business",     "price_usd": 199, "ad_accounts": 10, "campaigns": 200, "ai_analyses": 1000, "optimizations": 5000,  "users": 10},
    "agency":       {"label": "Agency",       "price_usd": 499, "ad_accounts": 50, "campaigns": 1000,"ai_analyses": 5000, "optimizations": 25000, "users": 50}
  }'::jsonb,
  'Per-plan monthly limits. Prices are placeholders: set your own.',
  true
),
(
  'upload_limits',
  '{"video_max_mb": 500, "image_max_mb": 30, "video_max_seconds": 241,
    "allowed_mime_types": ["video/mp4","video/quicktime","image/jpeg","image/png","image/webp"]}'::jsonb,
  'Client-side upload validation (server enforces bucket limits too).',
  true
),
(
  'meta_api_version',
  '"v26.0"'::jsonb,
  'Meta Graph / Marketing API version used by Edge Functions when META_API_VERSION secret is not set.',
  false
),
(
  'maintenance_mode',
  'false'::jsonb,
  'When true, the dashboard shows a maintenance banner and publishing is blocked.',
  true
)
on conflict (key) do update
  set value = excluded.value,
      description = excluded.description,
      is_public = excluded.is_public;

-- ---------------------------------------------------------------------
-- MAKE YOURSELF AN ADMIN (run separately after you register):
--
--   insert into public.user_roles (user_id, role)
--   select id, 'admin' from auth.users where email = 'you@example.com'
--   on conflict do nothing;
-- ---------------------------------------------------------------------
