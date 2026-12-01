// admin-dashboard.js — platform counts, recent users, audit log.
// Access is enforced twice: requireAuth({ admin: true }) in the browser and
// the is_admin() RLS policies in the database (the real protection).
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { $, errorMessage, escapeHtml, formatDate, formatNumber, t, toast, withSection } from '../ui.js';


async function count(table) {
  const { count: n, error } = await supabase.from(table).select('id', { count: 'exact', head: true });
  if (error) throw error;
  return n ?? 0;
}

function init() {
  withSection($('#stats'), async () => {
    const [users, businesses, campaigns, creatives, paid, pending] = await Promise.all([
      ...['profiles', 'businesses', 'campaigns', 'uploaded_creatives'].map(count),
      supabase.from('subscriptions').select('id', { count: 'exact', head: true }).eq('status', 'active').neq('plan', 'trial').then((r) => r.count ?? 0),
      supabase.from('payment_orders').select('id', { count: 'exact', head: true }).eq('status', 'awaiting_confirmation').then((r) => r.count ?? 0),
    ]);
    $('#stats').innerHTML = [
      ['admin.users', users], ['admin.businesses', businesses], ['admin.campaigns', campaigns], ['admin.creatives', creatives],
      ['admin.paidSubs', paid], ['admin.pendingTransfersShort', pending],
    ].map(([k, v]) => `<div class="stat"><div class="stat-label">${escapeHtml(t(k))}</div><div class="stat-value">${formatNumber(v)}</div></div>`).join('');
  });

  withSection($('#users'), async () => {
    const { data, error } = await supabase.from('profiles')
      .select('full_name, email, created_at, is_suspended').order('created_at', { ascending: false }).limit(20);
    if (error) throw error;
    if (!data.length) { $('#users').innerHTML = `<p class="empty">${escapeHtml(t('admin.empty'))}</p>`; return; }
    $('#users').innerHTML = `<table class="table"><thead><tr>
        <th scope="col">${escapeHtml(t('admin.colName'))}</th><th scope="col">${escapeHtml(t('admin.colEmail'))}</th>
        <th scope="col">${escapeHtml(t('admin.colJoined'))}</th><th scope="col">${escapeHtml(t('admin.colStatus'))}</th></tr></thead>
      <tbody>${data.map((u) => `<tr>
        <td>${escapeHtml(u.full_name || '—')}</td><td class="ltr">${escapeHtml(u.email)}</td>
        <td>${escapeHtml(formatDate(u.created_at))}</td>
        <td><span class="badge ${u.is_suspended ? 'badge-danger' : 'badge-success'}">${escapeHtml(t(u.is_suspended ? 'admin.suspended' : 'admin.active'))}</span></td>
      </tr>`).join('')}</tbody></table>`;
  });

  withSection($('#audit'), async () => {
    const { data, error } = await supabase.from('audit_logs')
      .select('created_at, action, actor_type, entity_type, entity_id').order('created_at', { ascending: false }).limit(15);
    if (error) throw error;
    if (!data.length) { $('#audit').innerHTML = `<p class="empty">${escapeHtml(t('admin.empty'))}</p>`; return; }
    $('#audit').innerHTML = `<table class="table"><thead><tr>
        <th scope="col">${escapeHtml(t('admin.colTime'))}</th><th scope="col">${escapeHtml(t('admin.colAction'))}</th>
        <th scope="col">${escapeHtml(t('admin.colActor'))}</th><th scope="col">${escapeHtml(t('admin.colEntity'))}</th></tr></thead>
      <tbody>${data.map((a) => `<tr>
        <td>${escapeHtml(formatDate(a.created_at))}</td><td class="mono">${escapeHtml(a.action)}</td>
        <td>${escapeHtml(a.actor_type)}</td><td class="mono">${escapeHtml([a.entity_type, a.entity_id].filter(Boolean).join(' · '))}</td>
      </tr>`).join('')}</tbody></table>`;
  });
}

async function loadMessages() {
  let q = supabase.from('contact_messages').select('id, name, email, subject, message, locale, created_at, handled_at')
    .order('created_at', { ascending: false }).limit(30);
  if (!$('#show-handled').checked) q = q.is('handled_at', null);
  const { data, error } = await q;
  if (error) throw error;
  if (!data.length) { $('#messages').innerHTML = `<p class="empty">${escapeHtml(t('admin.noMessages'))}</p>`; return; }
  $('#messages').innerHTML = `<ul class="notice-list">${data.map((m) => `<li data-id="${m.id}">
    <div class="row-between"><strong dir="auto">${escapeHtml(m.subject || m.name)}</strong><time class="subtle">${escapeHtml(formatDate(m.created_at))}</time></div>
    <div class="subtle"><span dir="auto">${escapeHtml(m.name)}</span> · <a class="ltr" href="mailto:${encodeURIComponent(m.email)}">${escapeHtml(m.email)}</a></div>
    <p dir="auto" style="white-space:pre-wrap;margin:6px 0">${escapeHtml(m.message)}</p>
    ${m.handled_at ? `<span class="badge badge-success">${escapeHtml(t('admin.handled'))}</span>` : `<button type="button" class="btn btn-ghost btn-sm" data-handled>${escapeHtml(t('admin.markHandled'))}</button>`}
  </li>`).join('')}</ul>`;
}

function initMessages(userId) {
  withSection($('#messages'), loadMessages);
  $('#show-handled').addEventListener('change', () => withSection($('#messages'), loadMessages));
  $('#messages').addEventListener('click', async (e) => {
    if (!e.target.closest('[data-handled]')) return;
    const id = e.target.closest('li').dataset.id;
    const { error } = await supabase.from('contact_messages').update({ handled_at: new Date().toISOString(), handled_by: userId }).eq('id', id);
    if (error) return toast(errorMessage(error), 'error');
    withSection($('#messages'), loadMessages);
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-dashboard', title: t('admin.title'), admin: true });
if (ctx) { init(); initMessages(ctx.user.id); }
