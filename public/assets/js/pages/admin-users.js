// admin-users.js — search users, suspend / unsuspend, grant / revoke platform admin.
import { bootPage } from '../app.js';
import { callFunction } from '../api.js';
import { supabase } from '../supabase.js';
import { badge, bindFilters, likeTerm, table } from '../admin-common.js';
import { $, confirmDialog, errorMessage, escapeHtml, formatDate, t, toast } from '../ui.js';

let me = null;
let lastFilters = {};

async function load(f) {
  lastFilters = f;
  const el = $('#table');
  let q = supabase.from('profiles').select('id, full_name, email, created_at, is_suspended, locale')
    .order('created_at', { ascending: false }).limit(100);
  const term = likeTerm(f.q);
  if (term) q = q.or(`email.ilike.%${term}%,full_name.ilike.%${term}%`);
  const { data, error } = await q;
  if (error) { el.innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  const ids = data.map((u) => u.id);
  const [{ data: roles }, { data: owned }] = await Promise.all([
    ids.length ? supabase.from('user_roles').select('user_id, role').in('user_id', ids) : { data: [] },
    ids.length ? supabase.from('businesses').select('owner_id, name, subscriptions(plan, status)').in('owner_id', ids) : { data: [] },
  ]);
  const admins = new Set((roles ?? []).filter((r) => r.role === 'admin' || r.role === 'super_admin').map((r) => r.user_id));
  const biz = new Map((owned ?? []).map((b) => [b.owner_id, b]));
  el.innerHTML = table([
    { label: 'admin.colName', render: (u) => `<strong>${escapeHtml(u.full_name || '—')}</strong>${admins.has(u.id) ? ` ${badge(t('admin.adminBadge'), 'badge-info')}` : ''}<div class="subtle ltr">${escapeHtml(u.email)}</div>` },
    { label: 'admin.colBusiness', render: (u) => {
      const b = biz.get(u.id); const s = Array.isArray(b?.subscriptions) ? b.subscriptions[0] : b?.subscriptions;
      return b ? `${escapeHtml(b.name)}<div class="subtle">${escapeHtml(s ? `${t(`plans.${s.plan}`)} · ${s.status}` : '')}</div>` : '—';
    } },
    { label: 'admin.colJoined', render: (u) => escapeHtml(formatDate(u.created_at, { dateStyle: 'medium' })) },
    { label: 'admin.colStatus', render: (u) => badge(t(u.is_suspended ? 'admin.suspended' : 'admin.active'), u.is_suspended ? 'badge-danger' : 'badge-success') },
    { label: '', cls: 'actions', render: (u) => u.id === me ? `<span class="subtle">${escapeHtml(t('team.you'))}</span>` : `
      <button type="button" class="btn btn-ghost btn-sm" data-act="suspend" data-val="${!u.is_suspended}">${escapeHtml(t(u.is_suspended ? 'admin.unsuspend' : 'admin.suspend'))}</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="admin" data-val="${!admins.has(u.id)}">${escapeHtml(t(admins.has(u.id) ? 'admin.revokeAdmin' : 'admin.makeAdmin'))}</button>` },
  ], data);
}

function init(ctx) {
  me = ctx.user.id;
  bindFilters($('#filters'), load);
  $('#table').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const userId = btn.closest('tr').dataset.id;
    const on = btn.dataset.val === 'true';
    const isSuspend = btn.dataset.act === 'suspend';
    const msg = isSuspend ? t(on ? 'admin.suspendConfirm' : 'admin.unsuspendConfirm') : t(on ? 'admin.makeAdminConfirm' : 'admin.revokeAdminConfirm');
    if (!await confirmDialog({ title: btn.textContent.trim(), message: msg, danger: on })) return;
    try {
      await callFunction('admin', isSuspend ? { action: 'suspend', user_id: userId, suspended: on } : { action: 'set_admin', user_id: userId, admin: on });
      toast(t('common.saved'), 'success');
      load(lastFilters);
    } catch (err) { toast(errorMessage(err), 'error'); }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-users', title: t('admin.usersTitle'), admin: true });
if (ctx) init(ctx);
