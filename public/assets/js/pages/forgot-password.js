import { ensureConfigured } from '../supabase.js';
import { requestPasswordReset } from '../auth.js';
import { $, errorMessage, liveClearErrors, setLoading, t, validateForm } from '../ui.js';

if (ensureConfigured()) {
  const form = $('#forgot-form');
  const alertBox = $('#form-alert');
  liveClearErrors(form);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertBox.hidden = true;
    if (!validateForm(form)) return;
    const button = form.querySelector('[type="submit"]');
    setLoading(button, true);
    try {
      await requestPasswordReset(form.email.value.trim());
      // Same message whether or not the email exists (prevents account enumeration).
      alertBox.className = 'alert alert-success';
      alertBox.textContent = t('auth.resetSent');
      form.reset();
    } catch (err) {
      alertBox.className = 'alert alert-danger';
      alertBox.textContent = errorMessage(err);
    } finally {
      alertBox.hidden = false;
      setLoading(button, false);
    }
  });
}
