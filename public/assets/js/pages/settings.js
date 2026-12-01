// settings.js — business profile + automation guard rails (budget limits).
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { $, $$, errorMessage, liveClearErrors, setFieldError, setLoading, t, toast, validateForm } from '../ui.js';


// Amounts are stored as integer minor units ("cents") to avoid floating-point errors.
const toCents = (v) => (v === '' || v === null ? null : Math.round(Number(v) * 100));
const fromCents = (c) => (c === null || c === undefined ? '' : (c / 100).toFixed(2));

async function init(ctx) {
  const business = ctx.business;
  await Promise.all([initBusiness(business), initRules(business)]);
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
}

async function initBusiness(business) {
  const form = $('#business-form');
  liveClearErrors(form);
  for (const k of ['name', 'category', 'website', 'default_currency', 'country_code', 'city', 'description', 'target_customers']) {
    form.elements[k].value = business[k] ?? '';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!validateForm(form)) return;
    const btn = form.querySelector('[type="submit"]');
    setLoading(btn, true);
    const val = (k) => form.elements[k].value.trim() || null;
    const payload = {
      name: val('name'),
      category: val('category'),
      website: val('website'),
      default_currency: (val('default_currency') || 'USD').toUpperCase(),
      country_code: val('country_code')?.toUpperCase() ?? null,
      city: val('city'),
      description: val('description'),
      target_customers: val('target_customers'),
    };
    const { error } = await supabase.from('businesses').update(payload).eq('id', business.id);
    setLoading(btn, false);
    if (error) return toast(errorMessage(error), 'error', 8000);
    Object.assign(business, payload);
    updateCurrencyLabels(payload.default_currency);
    toast(t('settings.businessSaved'), 'success');
  });
}

function updateCurrencyLabels(currency) {
  $$('[data-currency]').forEach((el) => { el.textContent = currency; });
  $('#currency-note').textContent = t('settings.automationLead', { currency });
}

async function initRules(business) {
  const form = $('#rules-form');
  liveClearErrors(form);
  const { data: rules, error } = await supabase.from('optimization_rules')
    .select('*').eq('business_id', business.id).maybeSingle();
  if (error || !rules) {
    form.innerHTML = `<div class="alert alert-danger"><p></p></div>`;
    form.querySelector('p').textContent = errorMessage(error);
    return;
  }
  updateCurrencyLabels(rules.currency || business.default_currency);

  const f = form.elements;
  f.autonomous_publishing_enabled.checked = rules.autonomous_publishing_enabled;
  f.autonomous_optimization_enabled.checked = rules.autonomous_optimization_enabled;
  f.max_daily.value = fromCents(rules.max_daily_budget_cents);
  f.max_monthly.value = fromCents(rules.max_monthly_spend_cents);
  f.max_lifetime.value = fromCents(rules.max_lifetime_budget_cents);
  f.max_budget_increase_pct.value = rules.max_budget_increase_pct;
  f.min_impressions_before_change.value = rules.min_impressions_before_change;
  f.min_days_before_change.value = rules.min_days_before_change;
  f.min_hours_between_changes.value = rules.min_hours_between_changes;
  f.pause_ctr.value = rules.pause_if_ctr_below_pct ?? '';
  f.pause_cpr.value = fromCents(rules.pause_if_cost_per_result_above_cents);

  const ackWrap = $('#ack-wrap');
  const alreadyAcknowledged = Boolean(rules.publishing_acknowledged_at);
  const syncAck = () => {
    ackWrap.hidden = !f.autonomous_publishing_enabled.checked || alreadyAcknowledged;
    if (ackWrap.hidden) setFieldError(f.ack, '');
  };
  f.autonomous_publishing_enabled.addEventListener('change', syncAck);
  syncAck();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const publishing = f.autonomous_publishing_enabled.checked;
    const valid = validateForm(form, {
      max_daily: (v) => (publishing && !v ? t('settings.capsRequired') : ''),
      max_monthly: (v, fm) => {
        if (publishing && !v) return t('settings.capsRequired');
        if (v && fm.max_daily.value && Number(fm.max_daily.value) > Number(v)) return t('settings.dailyGtMonthly');
        if (v && fm.max_lifetime.value && Number(fm.max_lifetime.value) > Number(v)) return t('settings.lifetimeGtMonthly');
        return '';
      },
      ack: () => (publishing && !alreadyAcknowledged && !f.ack.checked ? t('settings.ackRequired') : ''),
    });
    if (!valid) return;

    const btn = form.querySelector('[type="submit"]');
    setLoading(btn, true);
    const payload = {
      autonomous_publishing_enabled: publishing,
      autonomous_optimization_enabled: f.autonomous_optimization_enabled.checked,
      max_daily_budget_cents: toCents(f.max_daily.value),
      max_monthly_spend_cents: toCents(f.max_monthly.value),
      max_lifetime_budget_cents: toCents(f.max_lifetime.value),
      max_budget_increase_pct: Number(f.max_budget_increase_pct.value),
      min_impressions_before_change: Number(f.min_impressions_before_change.value),
      min_days_before_change: Number(f.min_days_before_change.value),
      min_hours_between_changes: Number(f.min_hours_between_changes.value),
      pause_if_ctr_below_pct: f.pause_ctr.value === '' ? null : Number(f.pause_ctr.value),
      pause_if_cost_per_result_above_cents: toCents(f.pause_cpr.value),
    };
    if (publishing && !alreadyAcknowledged) payload.publishing_acknowledged_at = new Date().toISOString();

    // The database re-checks these rules (constraint rules_publishing_requires_limits).
    const { error: upErr } = await supabase.from('optimization_rules').update(payload).eq('id', rules.id);
    setLoading(btn, false);
    if (upErr) return toast(errorMessage(upErr), 'error', 8000);
    toast(t('settings.rulesSaved'), 'success');
    if (payload.publishing_acknowledged_at) location.reload();
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'settings', title: t('settings.title') });
if (ctx) init(ctx);
