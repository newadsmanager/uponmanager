/**
 * admin-common.js — small helpers shared by the admin pages.
 * Every read here goes through RLS (is_admin() policies); every write goes through
 * the "admin" Edge Function, which re-checks the role and writes the audit log.
 */
import { escapeHtml, t } from './ui.js';

/** Renders a table. columns: [{ key, label, render?(row) → html, cls? }] */
export function table(columns, rows, emptyKey = 'admin.empty') {
  if (!rows.length) return `<p class="empty">${escapeHtml(t(emptyKey))}</p>`;
  return `<div class="table-wrap"><table class="table"><thead><tr>${columns.map((c) =>
    `<th scope="col">${c.label ? escapeHtml(t(c.label)) : ''}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr ${r.id ? `data-id="${escapeHtml(r.id)}"` : ''}>${columns.map((c) =>
      `<td class="${c.cls ?? ''}">${c.render ? c.render(r) : escapeHtml(r[c.key] ?? '—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

/** Calls fn with the filter form's values; re-runs (debounced) on every change. */
export function bindFilters(form, fn, wait = 300) {
  let timer;
  const run = () => fn(Object.fromEntries(new FormData(form)));
  form.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, wait); });
  form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
  run();
}

/** Escapes % and _ for ilike patterns, and commas/parentheses for PostgREST or() filters. */
export function likeTerm(q) {
  return String(q ?? '').trim().slice(0, 100).replace(/[%_\\]/g, (m) => `\\${m}`).replace(/[,()]/g, ' ');
}

export function badge(text, cls = '') {
  return `<span class="badge ${cls}">${escapeHtml(text)}</span>`;
}
