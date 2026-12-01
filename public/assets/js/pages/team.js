// team.js — members, roles and invitations (all changes go through the "team" Edge Function).
import { bootPage } from '../app.js';
import { callFunction } from '../api.js';
import { hasRole } from '../business.js';
import {
  $, confirmDialog, errorMessage, escapeHtml, formatDate, liveClearErrors, setLoading, t, toast, validateForm,
} from '../ui.js';

const state = { ctx: null };
const ROLE_OPTIONS = ['admin', 'editor', 'viewer'];

function roleBadge(role) {
  const cls = { owner: 'badge-info', admin: 'badge-success', editor: '', viewer: '' }[role] ?? '';
  return `<span class="badge ${cls}">${escapeHtml(t(`team.roles.${role}`))}</span>`;
}

async function load() {
  let data;
  try {
    data = await callFunction('team', { action: 'list' });
  } catch (err) {
    $('#members').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(err))}</p></div>`;
    return;
  }
  const isOwner = data.role === 'owner';
  $('#seats').textContent = t('team.seats', { used: data.seats.used, limit: data.seats.limit });
  $('#members').innerHTML = `<div class="table-wrap"><table class="table"><thead><tr>
      <th scope="col">${escapeHtml(t('team.member'))}</th><th scope="col">${escapeHtml(t('team.role'))}</th>
      <th scope="col"><span class="sr-only">${escapeHtml(t('team.actions'))}</span></th></tr></thead>
    <tbody>${data.members.map((m) => `<tr data-user="${m.user_id}">
      <td><strong>${escapeHtml(m.full_name || '—')}</strong>${m.me ? ` <span class="subtle">(${escapeHtml(t('team.you'))})</span>` : ''}<div class="subtle ltr">${escapeHtml(m.email ?? '')}</div></td>
      <td>${isOwner && m.role !== 'owner'
        ? `<select class="select" data-role aria-label="${escapeHtml(t('team.role'))}" style="width:auto">${ROLE_OPTIONS.map((r) => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${escapeHtml(t(`team.roles.${r}`))}</option>`).join('')}</select>`
        : roleBadge(m.role)}</td>
      <td style="text-align:end">${isOwner && m.role !== 'owner' ? `<button type="button" class="btn btn-ghost btn-sm" data-remove>${escapeHtml(t('team.remove'))}</button>` : ''}
        ${m.me && m.role !== 'owner' ? `<button type="button" class="btn btn-ghost btn-sm" data-leave>${escapeHtml(t('team.leave'))}</button>` : ''}</td>
    </tr>`).join('')}</tbody></table></div>`;

  const inv = data.invitations ?? [];
  $('#invitations').innerHTML = !hasRole(data.role, 'admin') ? `<p class="muted">${escapeHtml(t('team.adminsOnly'))}</p>`
    : !inv.length ? `<p class="empty">${escapeHtml(t('team.noInvites'))}</p>`
    : `<div class="table-wrap"><table class="table"><thead><tr>
        <th scope="col">${escapeHtml(t('auth.email'))}</th><th scope="col">${escapeHtml(t('team.role'))}</th>
        <th scope="col">${escapeHtml(t('team.expires'))}</th><th scope="col"><span class="sr-only">${escapeHtml(t('team.actions'))}</span></th></tr></thead>
      <tbody>${inv.map((i) => `<tr data-invite="${i.id}">
        <td class="ltr">${escapeHtml(i.email)}</td><td>${roleBadge(i.role)}</td><td>${escapeHtml(formatDate(i.expires_at))}</td>
        <td style="text-align:end">${isOwner ? `<button type="button" class="btn btn-ghost btn-sm" data-revoke>${escapeHtml(t('team.revoke'))}</button>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>`;
}

async function act(payload, okMsg) {
  try {
    await callFunction('team', payload);
    if (okMsg) toast(okMsg, 'success');
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

function init(ctx) {
  state.ctx = ctx;
  load();

  $('#members').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-role]');
    if (!sel) return;
    const userId = sel.closest('tr').dataset.user;
    if (!await act({ action: 'update_role', user_id: userId, role: sel.value }, t('team.roleUpdated'))) load();
  });
  $('#members').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-user]');
    if (!tr) return;
    if (e.target.closest('[data-remove]')) {
      if (!await confirmDialog({ title: t('team.remove'), message: t('team.removeConfirm'), danger: true })) return;
      if (await act({ action: 'remove', user_id: tr.dataset.user }, t('team.removed'))) load();
    }
    if (e.target.closest('[data-leave]')) {
      if (!await confirmDialog({ title: t('team.leave'), message: t('team.leaveConfirm'), danger: true })) return;
      if (await act({ action: 'remove', user_id: tr.dataset.user })) {
        try { localStorage.removeItem('activeBusiness'); } catch { /* ignore */ }
        location.assign('/dashboard/dashboard.html');
      }
    }
  });
  $('#invitations').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-invite]');
    if (tr && e.target.closest('[data-revoke]') && await act({ action: 'revoke', invitation_id: tr.dataset.invite }, t('team.revoked'))) load();
  });

  const form = $('#invite-form');
  liveClearErrors(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!validateForm(form)) return;
    const btn = form.querySelector('[type="submit"]');
    setLoading(btn, true);
    try {
      const { link } = await callFunction('team', { action: 'invite', email: form.elements.email.value.trim(), role: form.elements.role.value });
      const out = $('#invite-result');
      out.hidden = false;
      out.innerHTML = `<div class="alert alert-success" style="margin-top:var(--space-4)"><p>${escapeHtml(t('team.inviteCreated'))}</p>
        <div class="copy-row"><input class="input ltr" readonly value="${escapeHtml(link)}" aria-label="${escapeHtml(t('team.inviteLink'))}">
        <button type="button" class="btn btn-secondary btn-sm" data-copy>${escapeHtml(t('team.copy'))}</button></div></div>`;
      out.querySelector('[data-copy]').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(link); toast(t('team.copied'), 'success'); } catch { out.querySelector('input').select(); }
      });
      form.elements.email.value = '';
      load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setLoading(btn, false);
    }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'team', title: t('team.title') });
if (ctx) init(ctx);
