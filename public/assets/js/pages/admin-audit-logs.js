// admin-audit-logs.js — searchable, append-only audit trail.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { bindFilters, likeTerm, table } from '../admin-common.js';
import { $, errorMessage, escapeHtml, formatDate, t } from '../ui.js';

const PAGE = 100;
let filters = {};
let offset = 0;

function details(meta) {
  if (!meta || !Object.keys(meta).length) return '';
  const text = JSON.stringify(meta);
  return `<details><summary class="subtle">${escapeHtml(t('admin.details'))}</summary><pre class="mono ltr" style="white-space:pre-wrap;max-width:420px">${escapeHtml(text.length > 2000 ? `${text.slice(0, 2000)}…` : JSON.stringify(meta, null, 2))}</pre></details>`;
}

async function load(f, append = false) {
  if (!append) { filters = f; offset = 0; }
  let q = supabase.from('audit_logs')
    .select('id, created_at, action, actor_type, actor_id, business_id, entity_type, entity_id, metadata, ip_address')
    .order('id', { ascending: false }).range(offset, offset + PAGE - 1);
  const action = likeTerm(filters.action);
  if (action) q = q.ilike('action', `${action}%`);
  if (filters.actor) q = q.eq('actor_type', filters.actor);
  if (filters.from) q = q.gte('created_at', `${filters.from}T00:00:00Z`);
  if (filters.to) q = q.lte('created_at', `${filters.to}T23:59:59Z`);
  const { data, error } = await q;
  if (error) { $('#table').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  offset += data.length;
  const html = table([
    { label: 'admin.colTime', render: (a) => escapeHtml(formatDate(a.created_at)) },
    { label: 'admin.colAction', render: (a) => `<span class="mono">${escapeHtml(a.action)}</span>` },
    { label: 'admin.colActor', render: (a) => `${escapeHtml(a.actor_type)}<div class="subtle mono ltr">${escapeHtml((a.actor_id ?? '').slice(0, 8))}</div>` },
    { label: 'admin.colEntity', render: (a) => `<span class="mono ltr">${escapeHtml([a.entity_type, a.entity_id].filter(Boolean).join(' · '))}</span>` },
    { label: 'admin.details', render: (a) => details(a.metadata) },
  ], data.map(({ id, ...r }) => ({ ...r, rowId: id })));
  if (append) {
    const tmp = document.createElement('div'); tmp.innerHTML = html;
    $('#table tbody')?.append(...(tmp.querySelector('tbody')?.children ?? []));
  } else {
    $('#table').innerHTML = html;
  }
  let more = $('#more');
  if (!more) {
    $('#table').insertAdjacentHTML('afterend', `<button type="button" class="btn btn-ghost btn-sm" id="more">${escapeHtml(t('common.loadMore'))}</button>`);
    more = $('#more');
    more.addEventListener('click', () => load(filters, true));
  }
  more.hidden = data.length < PAGE;
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-audit-logs', title: t('admin.auditTitle'), admin: true });
if (ctx) bindFilters($('#filters'), (f) => load(f));
