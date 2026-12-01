import { ensureConfigured } from '../supabase.js';
import { redirectIfAuthenticated, safeNext, signIn } from '../auth.js';
import { $, errorMessage, liveClearErrors, setLoading, t, validateForm } from '../ui.js';

if (ensureConfigured()) init();

async function init() {
  if (await redirectIfAuthenticated()) return;

  const form = $('#login-form');
  const alertBox = $('#form-alert');
  const params = new URLSearchParams(location.search);
  if (params.get('suspended')) {
    alertBox.textContent = t('auth.suspended');
    alertBox.hidden = false;
  }
  if (params.get('reset') === 'ok') {
    alertBox.className = 'alert alert-success';
    alertBox.textContent = t('auth.resetOk');
    alertBox.hidden = false;
  }
  liveClearErrors(form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.hidden = true;
    if (!validateForm(form)) return;

    const button = form.querySelector('[type="submit"]');
    setLoading(button, true);
    try {
      await signIn({ email: form.email.value.trim(), password: form.password.value });
      location.replace(location.pathname.includes('/public/') ? './dashboard/dashboard.html' : safeNext(params.get('next')));
    } catch (err) {
      alertBox.className = 'alert alert-danger';
      alertBox.textContent = errorMessage(err);
      alertBox.hidden = false;
      setLoading(button, false);
    }
  });
}
