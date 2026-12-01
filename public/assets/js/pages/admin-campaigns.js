// admin-campaigns.js — every campaign on the platform (read only; customers own their campaigns).
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { badge, bindFilters, likeTerm, table } from '../admin-common.js';
import { $, errorMessage, escapeHtml, formatDate, formatMoney, t } from '../ui.js';

const CLS = { active: 'badge-success', paused: 'badge-warning', error: 'badge-danger', rejected: 'badge-danger', in_review: 'badge-info', publishing: 'badge-info' };

async function load(f) {
  let q = supabase.from('campaigns')
    .select('id, name, status, objective, currency, max_spend_cents, is_simulated, is_autonomous, created_at, last_error, businesses(name)')
    .neq('status', 'deleted').order('created_at', { ascending: false }).limit(200);
  if (f.status) q = q.eq('status', f.status);
  const term = likeTerm(f.q);
  if (term) q = q.ilike('name', `%${term}%`);
  const { data, error } = await q;
  if (error) { $('#table').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  $('#table').innerHTML = table([
    { label: 'admin.colCampaign', render: (c) => `<strong dir="auto">${escapeHtml(c.name)}</strong>${c.is_simulated ? ` ${badge(t('common.simulated'), 'badge-sim')}` : ''}<div class="subtle">${escapeHtml(c.objective)}</div>` },
    { label: 'admin.colBusiness', render: (c) => escapeHtml(c.businesses?.name ?? '—') },
    { label: 'admin.colStatus', render: (c) => `${badge(c.status, CLS[c.status])}${c.last_error ? `<div class="subtle" dir="auto">${escapeHtml(String(c.last_error.message ?? '').slice(0, 80))}</div>` : ''}` },
    { label: 'admin.maxSpend', render: (c) => `<span class="ltr">${escapeHtml(formatMoney(c.max_spend_cents, c.currency))}</span>` },
    { label: 'admin.autonomous', render: (c) => escapeHtml(t(c.is_autonomous ? 'common.on' : 'common.off')) },
    { label: 'admin.colJoined', render: (c) => escapeHtml(formatDate(c.created_at, { dateStyle: 'medium' })) },
  ], data);
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-campaigns', title: t('admin.campaignsTitle'), admin: true });
if (ctx) bindFilters($('#filters'), load);
