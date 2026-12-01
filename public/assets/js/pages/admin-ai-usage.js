// admin-ai-usage.js — AI analyses, recommendations, optimization reviews and tokens per business for a month.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { bindFilters, table } from '../admin-common.js';
import { $, errorMessage, escapeHtml, formatNumber, t } from '../ui.js';

async function load(f) {
  const month = /^\d{4}-\d{2}$/.test(f.month ?? '') ? f.month : new Date().toISOString().slice(0, 7);
  const { data, error } = await supabase.rpc('admin_ai_usage', { p_month: `${month}-01` });
  if (error) { $('#table').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  const rows = (data ?? []).filter((r) => r.analyses || r.recommendations || r.optimizations)
    .sort((a, b) => Number(b.tokens) - Number(a.tokens));
  const total = (k) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  const num = (k) => ({ label: `admin.col_${k}`, cls: 'num', render: (r) => formatNumber(Number(r[k] ?? 0)) });
  $('#table').innerHTML = `<section class="stats" style="margin-bottom:var(--space-5)">${['analyses', 'recommendations', 'optimizations', 'tokens'].map((k) =>
    `<div class="stat"><div class="stat-label">${escapeHtml(t(`admin.col_${k}`))}</div><div class="stat-value">${formatNumber(total(k))}</div></div>`).join('')}</section>
    ${table([
      { label: 'admin.colBusiness', render: (r) => escapeHtml(r.business_name) },
      { label: 'admin.colPlan', render: (r) => escapeHtml(t(`plans.${r.plan ?? 'trial'}`)) },
      num('analyses'), num('recommendations'), num('optimizations'), num('tokens'),
    ], rows)}`;
}

function init() {
  const input = $('#filters [name="month"]');
  input.value = new Date().toISOString().slice(0, 7);
  bindFilters($('#filters'), load);
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-ai-usage', title: t('admin.aiUsageTitle'), admin: true });
if (ctx) init();
