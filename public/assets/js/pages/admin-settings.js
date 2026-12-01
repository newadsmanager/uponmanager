// admin-settings.js — maintenance mode, Meta API version, payment methods, plan prices and limits.
// Saved straight to system_settings (admin-only RLS); a database trigger writes each change to the audit log.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { $, errorMessage, escapeHtml, setLoading, t, toast } from '../ui.js';

const PROVIDERS = [
  ['qicard', 'Qi Card'], ['fib', 'FIB'], ['zaincash', 'ZainCash'], ['stripe', 'Stripe'], ['paypal', 'PayPal'], ['bank_transfer', null],
];
const PLANS = ['trial', 'starter', 'professional', 'business', 'agency'];
const FIELDS = ['price_usd', 'price_iqd', 'ad_accounts', 'campaigns', 'ai_analyses', 'optimizations', 'users'];
let values = {};

async function save(key, value, btn) {
  setLoading(btn, true);
  const { error } = await supabase.from('system_settings').update({ value }).eq('key', key);
  setLoading(btn, false);
  if (error) { toast(errorMessage(error), 'error'); return false; }
  values[key] = value;
  return true;
}

async function init() {
  const { data, error } = await supabase.from('system_settings').select('key, value');
  if (error) { $('#main').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  values = Object.fromEntries(data.map((r) => [r.key, r.value]));

  // ---- general ----
  const g = $('#general-form');
  g.elements.maintenance_mode.checked = values.maintenance_mode === true;
  g.elements.meta_api_version.value = values.meta_api_version ?? 'v26.0';
  g.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = g.querySelector('[type="submit"]');
    const version = g.elements.meta_api_version.value.trim();
    if (!/^v\d{2}\.\d$/.test(version)) { toast(t('admin.badVersion'), 'error'); return; }
    if (await save('maintenance_mode', g.elements.maintenance_mode.checked, btn) && await save('meta_api_version', version, btn)) toast(t('common.saved'), 'success');
  });

  // ---- billing ----
  const b = $('#billing-form');
  const billing = values.billing ?? {};
  $('#provider-toggles').innerHTML = PROVIDERS.map(([id, name]) => `
    <label class="method"><input type="checkbox" name="p_${id}" ${billing.providers?.[id] !== false ? 'checked' : ''}>
      <div><strong>${escapeHtml(name ?? t('billing.bankTransfer'))}</strong><span>${escapeHtml(t(`admin.providerSecrets.${id}`))}</span></div></label>`).join('');
  b.elements.yearly_months_charged.value = billing.yearly_months_charged ?? 10;
  b.elements.bank_en.value = billing.bank_transfer?.en ?? '';
  b.elements.bank_ar.value = billing.bank_transfer?.ar ?? '';
  b.addEventListener('submit', async (e) => {
    e.preventDefault();
    const months = Number(b.elements.yearly_months_charged.value);
    if (!Number.isInteger(months) || months < 1 || months > 12) { toast(t('admin.badMonths'), 'error'); return; }
    const next = {
      ...billing,
      providers: Object.fromEntries(PROVIDERS.map(([id]) => [id, b.elements[`p_${id}`].checked])),
      yearly_months_charged: months,
      bank_transfer: { en: b.elements.bank_en.value.trim(), ar: b.elements.bank_ar.value.trim() },
    };
    if (await save('billing', next, b.querySelector('[type="submit"]'))) toast(t('common.saved'), 'success');
  });

  // ---- plans ----
  const limits = values.plan_limits ?? {};
  $('#plans-table').innerHTML = `<table class="table plan-table"><thead><tr><th scope="col">${escapeHtml(t('admin.colPlan'))}</th>
    ${FIELDS.map((f) => `<th scope="col">${escapeHtml(t(`admin.planField.${f}`))}</th>`).join('')}</tr></thead>
    <tbody>${PLANS.map((p) => `<tr><th scope="row">${escapeHtml(t(`plans.${p}`))}</th>
      ${FIELDS.map((f) => `<td><input class="input" type="number" min="0" step="1" name="${p}.${f}" value="${escapeHtml(limits[p]?.[f] ?? '')}"
        aria-label="${escapeHtml(`${t(`plans.${p}`)} — ${t(`admin.planField.${f}`)}`)}" ${p === 'trial' && f.startsWith('price') ? 'disabled' : ''}></td>`).join('')}
    </tr>`).join('')}</tbody></table>`;
  $('#plans-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = structuredClone(limits);
    for (const input of e.currentTarget.querySelectorAll('input[name]')) {
      if (input.disabled) continue;
      const [p, f] = input.name.split('.');
      const v = input.value === '' ? null : Number(input.value);
      if (v !== null && (!Number.isFinite(v) || v < 0)) { input.focus(); toast(t('admin.badNumber'), 'error'); return; }
      next[p] = { ...(next[p] ?? {}), [f]: v };
    }
    if (await save('plan_limits', next, e.currentTarget.querySelector('[type="submit"]'))) toast(t('common.saved'), 'success');
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-settings', title: t('admin.settingsTitle'), admin: true });
if (ctx) init();
