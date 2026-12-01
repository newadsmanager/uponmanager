/**
 * config.js — PUBLIC browser configuration.
 *
 * Only values that are safe to expose belong here:
 *   - SUPABASE_URL                  (public project URL)
 *   - SUPABASE_ANON_KEY             (anon / "publishable" key — designed to be public;
 *                                    Row Level Security protects the data)
 *
 * NEVER put these here: service_role / secret key, OpenAI key, Meta app secret,
 * token encryption key. Those live only in Supabase Edge Function secrets.
 *
 * Edit the two values below with your project's details:
 *   Supabase Dashboard → Project Settings → API (or "API Keys").
 */
export const CONFIG = Object.freeze({
  APP_NAME: 'AI Ads Manager',

  SUPABASE_URL: 'https://zvkibrayxseuewvaqkav.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_m8dULKBAEicGLkfk1KXhGg_VdE5eG8M',

  STORAGE_BUCKET: 'creatives',

  // Client-side checks (the storage bucket enforces its own limits server-side).
  UPLOAD: Object.freeze({
    VIDEO_MAX_MB: 500,
    IMAGE_MAX_MB: 30,
    VIDEO_MAX_SECONDS: 241,
    VIDEO_TYPES: Object.freeze(['video/mp4', 'video/quicktime']),
    IMAGE_TYPES: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  }),

  REQUEST_TIMEOUT_MS: 30000,
});

/** True once the placeholders above have been replaced. */
export function isConfigured() {
  return (
    /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(CONFIG.SUPABASE_URL) &&
    !CONFIG.SUPABASE_ANON_KEY.startsWith('YOUR-') &&
    CONFIG.SUPABASE_ANON_KEY.length > 20
  );
}
