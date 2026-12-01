/**
 * app.js — common bootstrap for every authenticated page:
 * config check → auth guard → maintenance flag → app shell.
 */
import { ensureConfigured, supabase } from './supabase.js';
import { getLang, onLanguageChange, setLang, SUPPORTED, t } from './i18n.js';
import { requireAuth, signOut } from './auth.js';
import { errorMessage, renderAppShell } from './ui.js';
import { hasRole } from './business.js';

export async function bootPage({ active, title, admin = false }) {
  if (!ensureConfigured()) return null;
  try {
    const ctx = await requireAuth({ admin });

    // Language: the profile is the source of truth across devices.
    let hasLocalChoice = false;
    try { hasLocalChoice = Boolean(localStorage.getItem('lang')); } catch { /* ignore */ }
    const profileLang = ctx.profile?.locale;
    if (!hasLocalChoice && SUPPORTED.includes(profileLang) && profileLang !== getLang()) {
      setLang(profileLang); // reloads once; afterwards a local choice exists
      return null;
    }
    onLanguageChange(async (lang) => {
      await supabase.from('profiles').update({ locale: lang }).eq('id', ctx.user.id);
    });

    const { data: maint } = await supabase
      .from('system_settings').select('value').eq('key', 'maintenance_mode').maybeSingle();
    renderAppShell({ active, title, ctx, onSignOut: signOut, maintenance: maint?.value === true });
    applyRoleGuards(ctx.role);
    return ctx;
  } catch (err) {
    console.error(err);
    const main = document.querySelector('main') || document.body;
    main.innerHTML = `<div class="card" style="max-width:560px;margin:48px auto;"><div class="card-body">
      <h2></h2><p class="muted"></p>
      <button class="btn btn-primary" type="button"></button></div></div>`;
    main.querySelector('h2').textContent = t('common.accountLoadFailed');
    main.querySelector('button').textContent = t('common.reload');
    main.querySelector('p').textContent = errorMessage(err);
    main.querySelector('button').addEventListener('click', () => location.reload());
    return null;
  }
}

/**
 * Disables controls the user's team role can't use (the server enforces this too).
 *   <button data-min-role="admin">…</button>   <form data-min-role="editor">…</form>
 */
export function applyRoleGuards(role, root = document) {
  root.querySelectorAll('[data-min-role]').forEach((el) => {
    if (hasRole(role, el.dataset.minRole)) return;
    const targets = el.matches('form, fieldset') ? el.querySelectorAll('input, select, textarea, button') : [el];
    targets.forEach((x) => { x.disabled = true; x.setAttribute('aria-disabled', 'true'); });
    el.title = t('team.roleBlocked');
  });
}
