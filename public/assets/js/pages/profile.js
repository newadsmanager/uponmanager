// profile.js — personal details, language, time zone, password, global sign-out.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { PASSWORD_RULES, updatePassword } from '../auth.js';
import { getLang, setLang } from '../i18n.js';
import { $, errorMessage, liveClearErrors, setLoading, t, toast, validateForm } from '../ui.js';


function timeZones() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') return Intl.supportedValuesOf('timeZone');
  } catch { /* older Safari */ }
  return ['UTC', 'Asia/Baghdad', 'Asia/Dubai', 'Asia/Riyadh', 'Africa/Cairo', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles'];
}

function init(ctx) {
  const form = $('#profile-form');
  liveClearErrors(form);
  const tzSelect = form.elements.timezone;
  const zones = timeZones();
  const current = ctx.profile?.timezone || 'UTC';
  if (!zones.includes(current)) zones.unshift(current);
  tzSelect.innerHTML = zones.map((z) => `<option value="${z}">${z.replace(/_/g, ' ')}</option>`).join('');
  tzSelect.value = current;
  form.elements.full_name.value = ctx.profile?.full_name ?? '';
  $('#email').value = ctx.user.email;
  form.elements.locale.value = getLang();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!validateForm(form)) return;
    const btn = form.querySelector('[type="submit"]');
    setLoading(btn, true);
    const locale = form.elements.locale.value;
    const { error } = await supabase.from('profiles').update({
      full_name: form.elements.full_name.value.trim(),
      timezone: tzSelect.value,
      locale,
    }).eq('id', ctx.user.id);
    setLoading(btn, false);
    if (error) return toast(errorMessage(error), 'error');
    if (locale !== getLang()) setLang(locale); // reloads in the new language
    else toast(t('common.saved'), 'success');
  });

  const pwForm = $('#password-form');
  liveClearErrors(pwForm);
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const valid = validateForm(pwForm, {
      password: (v) => { const k = PASSWORD_RULES.check(v); return k ? t(k) : ''; },
      password_confirm: (v, f) => (v === f.password.value ? '' : t('auth.passwordsMismatch')),
    });
    if (!valid) return;
    const btn = pwForm.querySelector('[type="submit"]');
    setLoading(btn, true);
    try {
      await updatePassword(pwForm.elements.password.value);
      pwForm.reset();
      toast(t('profile.passwordUpdated'), 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setLoading(btn, false);
    }
  });

  $('#sign-out-all').addEventListener('click', async (e) => {
    setLoading(e.currentTarget, true);
    await supabase.auth.signOut({ scope: 'global' });
    location.replace('/login.html');
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'profile', title: t('profile.title') });
if (ctx) init(ctx);
