import { ensureConfigured } from '../supabase.js';
import { PASSWORD_RULES, redirectIfAuthenticated, signUp } from '../auth.js';
import { $, errorMessage, liveClearErrors, setLoading, t, validateForm } from '../ui.js';

if (ensureConfigured()) init();

async function init() {
  if (await redirectIfAuthenticated()) return;

  const form = $('#register-form');
  const alertBox = $('#form-alert');
  liveClearErrors(form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.hidden = true;
    const valid = validateForm(form, {
      password: (v) => { const k = PASSWORD_RULES.check(v); return k ? t(k) : ''; },
      terms: () => (form.terms.checked ? '' : t('auth.acceptTerms')),
    });
    if (!valid) return;

    const button = form.querySelector('[type="submit"]');
    setLoading(button, true);
    try {
      const email = form.email.value.trim();
      const { needsConfirmation } = await signUp({
        email,
        password: form.password.value,
        fullName: form.full_name.value.trim(),
        businessName: form.business_name.value.trim(),
      });
      if (needsConfirmation) {
        $('#confirm-text').textContent = t('auth.confirmSent', { email });
        $('#register-view').hidden = true;
        $('#confirm-view').hidden = false;
      } else {
        location.replace('./dashboard/dashboard.html');
      }
    } catch (err) {
      alertBox.textContent = errorMessage(err);
      alertBox.hidden = false;
      setLoading(button, false);
    }
  });
}
