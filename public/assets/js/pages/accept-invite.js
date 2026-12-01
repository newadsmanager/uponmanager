// accept-invite.js — joins a business from an invitation link (?token=…).
// Signed-out visitors are sent to sign in and come back here afterwards.
import { bootPage } from '../app.js';
import { callFunction } from '../api.js';
import { setActiveBusinessId } from '../business.js';
import { $, errorMessage, escapeHtml, setLoading, t } from '../ui.js';

function init(ctx) {
  const box = $('#accept');
  const token = new URLSearchParams(location.search).get('token') ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) {
    box.innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(t('team.inviteInvalid'))}</p></div>`;
    return;
  }
  box.innerHTML = `<p>${escapeHtml(t('team.acceptIntro', { email: ctx.user.email }))}</p>
    <div class="form-actions"><a class="btn btn-ghost" href="/dashboard/dashboard.html">${escapeHtml(t('common.cancel'))}</a>
    <button type="button" class="btn btn-primary" id="accept-btn">${escapeHtml(t('team.acceptBtn'))}</button></div>`;
  $('#accept-btn').addEventListener('click', async (e) => {
    setLoading(e.currentTarget, true);
    try {
      // Explicitly no business_id: the invitation decides which business.
      const { business_id: businessId } = await callFunction('team', { action: 'accept', token, business_id: undefined });
      setActiveBusinessId(businessId);
      location.assign('/dashboard/dashboard.html');
    } catch (err) {
      box.innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(err))}</p></div>`;
    }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'team', title: t('team.acceptTitle') });
if (ctx) init(ctx);
