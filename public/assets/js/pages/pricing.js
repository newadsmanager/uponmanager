// pricing.js — public pricing from the public plan_limits / billing settings (readable without sign-in).
import './landing.js';
import { configured, supabase } from '../supabase.js';
import { $, $$, escapeHtml, formatNumber, t } from '../ui.js';

const PLANS = ['starter', 'professional', 'business', 'agency'];
let period = 'monthly';
let data = null;

const money = (v, c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: c, maximumFractionDigits: c === 'IQD' ? 0 : 2 }).format(v);

function render() {
  const plans = data.plan_limits ?? {};
  const months = data.billing?.yearly_months_charged ?? 10;
  const mul = period === 'yearly' ? months : 1;
  $('#yearly-note').hidden = period !== 'yearly';
  $('#yearly-note').textContent = t('billing.yearlyNote', { months });
  $('#plans').innerHTML = PLANS.filter((p) => plans[p]).map((id) => {
    const p = plans[id];
    return `<article class="plan-card ${id === 'professional' ? 'is-featured' : ''}">
      <h3>${escapeHtml(t(`plans.${id}`))}</h3>
      <div class="plan-price ltr">${p.price_usd ? escapeHtml(money(p.price_usd * mul, 'USD')) : '—'} <small>/ ${escapeHtml(t(period === 'yearly' ? 'billing.perYear' : 'billing.perMonth'))}</small></div>
      ${p.price_iqd ? `<div class="subtle ltr">${escapeHtml(money(p.price_iqd * mul, 'IQD'))}</div>` : ''}
      <ul>
        <li>${escapeHtml(t('billing.featAccounts', { n: formatNumber(p.ad_accounts) }))}</li>
        <li>${escapeHtml(t('billing.featCampaigns', { n: formatNumber(p.campaigns) }))}</li>
        <li>${escapeHtml(t('billing.featAnalyses', { n: formatNumber(p.ai_analyses) }))}</li>
        <li>${escapeHtml(t('billing.featOptimizations', { n: formatNumber(p.optimizations) }))}</li>
        <li>${escapeHtml(t('billing.featUsers', { n: formatNumber(p.users) }))}</li>
      </ul>
      <a class="btn ${id === 'professional' ? 'btn-primary' : 'btn-secondary'}" href="./register.html">${escapeHtml(t('common.startTrial'))}</a>
    </article>`;
  }).join('');
}

async function init() {
  if (!configured) { $('#plans').innerHTML = `<p class="muted">${escapeHtml(t('public.pricingUnavailable'))}</p>`; return; }
  const { data: rows, error } = await supabase.from('system_settings').select('key, value').in('key', ['plan_limits', 'billing']);
  if (error) { $('#plans').innerHTML = `<p class="muted">${escapeHtml(t('public.pricingUnavailable'))}</p>`; return; }
  data = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  render();
  $$('[data-period]').forEach((b) => b.addEventListener('click', () => {
    period = b.dataset.period;
    $$('[data-period]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render();
  }));
}
init();
