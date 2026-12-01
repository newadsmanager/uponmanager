import { ensureConfigured, supabase } from '../supabase.js';
import { PASSWORD_RULES, updatePassword } from '../auth.js';
import { $, errorMessage, liveClearErrors, setLoading, t, validateForm } from '../ui.js';

if (ensureConfigured()) init();

async function init() {
  const form = $('#reset-form');
  const alertBox = $('#form-alert');
  liveClearErrors(form);

  // The recovery link signs the user in via the URL; the client parses it on load.
  let ready = false;
  const show = () => {
    if (ready) return;
    ready = true;
    $('#checking').hidden = true;
    form.hidden = false;
    form.password.focus();
  };
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY' || (session && event === 'SIGNED_IN')) show();
  });
  const { data } = await supabase.auth.getSession();
  if (data.session) show();
  setTimeout(() => {
    if (!ready) {
      $('#checking').hidden = true;
      $('#expired').hidden = false;
    }
  }, 4000);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.hidden = true;
    const valid = validateForm(form, {
      password: (v) => { const k = PASSWORD_RULES.check(v); return k ? t(k) : ''; },
      password_confirm: (v, f) => (v === f.password.value ? '' : t('auth.passwordsMismatch')),
    });
    if (!valid) return;
    const button = form.querySelector('[type="submit"]');
    setLoading(button, true);
    try {
      await updatePassword(form.password.value);
      await supabase.auth.signOut();
      location.replace('/login.html?reset=ok');
    } catch (err) {
      alertBox.textContent = errorMessage(err);
      alertBox.hidden = false;
      setLoading(button, false);
    }
  });
}
