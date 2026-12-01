/**
 * supabase.js — single shared Supabase browser client.
 * Loaded as an ES module straight from the jsDelivr CDN: no bundler or npm build needed.
 * For strict reproducibility, pin an exact version (e.g. @2.49.4) after testing.
 */
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { CONFIG, isConfigured } from './config.js';
import { t } from './i18n.js';

export const configured = isConfigured();

export const supabase = configured
  ? createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Implicit flow lets email confirmation / reset links work even when
        // opened on a different device than the one that requested them.
        detectSessionInUrl: true,
      },
    })
  : null;

/**
 * Replaces the page with setup instructions when config.js still has placeholders.
 * Returns false in that case so callers can stop.
 */
export function ensureConfigured() {
  if (configured) return true;
  const target = document.querySelector('main') || document.body;
  target.innerHTML = `
    <div class="card" style="max-width:560px;margin:48px auto;">
      <div class="card-body stack"><h2></h2><p class="muted"></p></div>
    </div>`;
  target.querySelector('h2').textContent = t('common.configTitle');
  target.querySelector('p').textContent = t('common.configBody');
  return false;
}
