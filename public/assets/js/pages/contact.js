// contact.js — public contact form → "contact" Edge Function (no sign-in, rate limited, honeypot).
import './landing.js';
import { CONFIG } from '../config.js';
import { configured } from '../supabase.js';
import { getLang } from '../i18n.js';
import { $, errorMessage, escapeHtml, liveClearErrors, setLoading, t, validateForm } from '../ui.js';

const form = $('#contact-form');
liveClearErrors(form);
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!validateForm(form)) return;
  const out = $('#contact-result');
  if (!configured) { out.innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(t('public.contactUnavailable'))}</p></div>`; return; }
  const btn = form.querySelector('[type="submit"]');
  setLoading(btn, true);
  try {
    const res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CONFIG.SUPABASE_ANON_KEY, Authorization: `Bearer ${CONFIG.SUPABASE_ANON_KEY}` },
      body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), locale: getLang() }),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(payload?.error?.message ?? t('errors.requestFailed', { status: res.status }));
      err.code = payload?.error?.code;
      throw err;
    }
    form.reset();
    out.innerHTML = `<div class="alert alert-success" style="margin-top:var(--space-4)"><p>${escapeHtml(t('public.sent'))}</p></div>`;
  } catch (err) {
    out.innerHTML = `<div class="alert alert-danger" style="margin-top:var(--space-4)"><p>${escapeHtml(errorMessage(err))}</p></div>`;
  } finally {
    setLoading(btn, false);
  }
});
