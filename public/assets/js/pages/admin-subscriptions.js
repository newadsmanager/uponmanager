// admin-subscriptions.js — subscriptions list with manual override, bank transfers to
// confirm, and recent payment orders from every provider.
import { bootPage } from '../app.js';
import { callFunction } from '../api.js';
import { supabase } from '../supabase.js';
import { badge, bindFilters, likeTerm, table } from '../admin-common.js';
import { $, confirmDialog, errorMessage, escapeHtml, formatDate, t, toast, withSection } from '../ui.js';

const STATUS_CLS = { active: 'badge-success', trialing: 'badge-info', past_due: 'badge-warning', canceled: '', expired: 'badge-danger',
  paid: 'badge-success', pending: 'badge-warning', awaiting_confirmation: 'badge-warning', failed: 'badge-danger' };
let rows = [];
let lastFilters = {};

const money = (a, c) => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: c, maximumFractionDigits: c === 'IQD' ? 0 : 2 }).format(a); } catch { return `${a} ${c}`; } };

async function loadSubs(f) {
  lastFilters = f;
  let q = supabase.from('subscriptions')
    .select('id, business_id, plan, status, provider, trial_ends_at, current_period_end, updated_at, businesses!inner(name, owner_id)')
    .order('updated_at', { ascending: false }).limit(200);
  if (f.status) q = q.eq('status', f.status);
  const term = likeTerm(f.q);
  if (term) q = q.ilike('businesses.name', `%${term}%`);
  const { data, error } = await q;
  if (error) { $('#table').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  rows = data;
  $('#table').innerHTML = table([
    { label: 'admin.colBusiness', render: (s) => escapeHtml(s.businesses?.name ?? '—') },
    { label: 'admin.colPlan', render: (s) => escapeHtml(t(`plans.${s.plan}`)) },
    { label: 'admin.colStatus', render: (s) => badge(t(`admin.subStatus.${s.status}`), STATUS_CLS[s.status]) },
    { label: 'admin.periodEnd', render: (s) => escapeHtml(formatDate(s.plan === 'trial' ? s.trial_ends_at : s.current_period_end, { dateStyle: 'medium' })) },
    { label: 'admin.colProvider', render: (s) => escapeHtml(s.provider ?? '—') },
    { label: '', render: () => `<button type="button" class="btn btn-ghost btn-sm" data-edit>${escapeHtml(t('common.edit'))}</button>` },
  ], data.map((s) => ({ ...s, id: s.business_id })));
}

async function loadPending() {
  const { data, error } = await supabase.from('payment_orders')
    .select('id, business_id, plan, period, amount, currency, provider_ref, created_at, businesses(name)')
    .eq('provider', 'bank_transfer').eq('status', 'awaiting_confirmation').order('created_at');
  if (error) throw error;
  $('#pending').innerHTML = table([
    { label: 'admin.colBusiness', render: (o) => escapeHtml(o.businesses?.name ?? '—') },
    { label: 'admin.reference', render: (o) => `<span class="mono ltr">${escapeHtml(o.provider_ref ?? '')}</span>` },
    { label: 'admin.colPlan', render: (o) => `${escapeHtml(t(`plans.${o.plan}`))} · ${escapeHtml(t(o.period === 'yearly' ? 'billing.yearly' : 'billing.monthly'))}` },
    { label: 'admin.amount', render: (o) => `<span class="ltr">${escapeHtml(money(Number(o.amount), o.currency))}</span>` },
    { label: 'admin.colTime', render: (o) => escapeHtml(formatDate(o.created_at)) },
    { label: '', render: () => `<button type="button" class="btn btn-primary btn-sm" data-order="confirm_order">${escapeHtml(t('admin.confirmPayment'))}</button>
      <button type="button" class="btn btn-ghost btn-sm" data-order="reject_order">${escapeHtml(t('admin.reject'))}</button>` },
  ], data, 'admin.noPending');
}

async function loadOrders() {
  const { data, error } = await supabase.from('payment_orders')
    .select('id, plan, period, provider, amount, currency, status, created_at, paid_at, businesses(name)')
    .order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  $('#orders').innerHTML = table([
    { label: 'admin.colTime', render: (o) => escapeHtml(formatDate(o.created_at)) },
    { label: 'admin.colBusiness', render: (o) => escapeHtml(o.businesses?.name ?? '—') },
    { label: 'admin.colPlan', render: (o) => `${escapeHtml(t(`plans.${o.plan}`))} · ${escapeHtml(t(o.period === 'yearly' ? 'billing.yearly' : 'billing.monthly'))}` },
    { label: 'admin.colProvider', render: (o) => escapeHtml(o.provider === 'bank_transfer' ? t('billing.bankTransfer') : o.provider) },
    { label: 'admin.amount', render: (o) => `<span class="ltr">${escapeHtml(money(Number(o.amount), o.currency))}</span>` },
    { label: 'admin.colStatus', render: (o) => badge(t(`billing.status.${o.status}`), STATUS_CLS[o.status]) },
  ], data);
}

function init() {
  bindFilters($('#filters'), loadSubs);
  withSection($('#pending'), loadPending);
  withSection($('#orders'), loadOrders);

  $('#pending').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-order]');
    if (!btn) return;
    const confirmIt = btn.dataset.order === 'confirm_order';
    if (!await confirmDialog({ title: btn.textContent.trim(), message: t(confirmIt ? 'admin.confirmPaymentMsg' : 'admin.rejectMsg'), danger: !confirmIt })) return;
    try {
      await callFunction('admin', { action: btn.dataset.order, order_id: btn.closest('tr').dataset.id });
      toast(t('common.saved'), 'success');
      withSection($('#pending'), loadPending);
      withSection($('#orders'), loadOrders);
      loadSubs(lastFilters);
    } catch (err) { toast(errorMessage(err), 'error'); }
  });

  const dlg = $('#sub-dialog');
  const form = $('#sub-form');
  let editing = null;
  $('#table').addEventListener('click', (e) => {
    if (!e.target.closest('[data-edit]')) return;
    editing = rows.find((r) => r.business_id === e.target.closest('tr').dataset.id);
    if (!editing) return;
    $('#sub-business').textContent = editing.businesses?.name ?? '';
    form.elements.plan.value = editing.plan;
    form.elements.status.value = editing.status;
    const end = editing.plan === 'trial' ? editing.trial_ends_at : editing.current_period_end;
    form.elements.period_end.value = end ? end.slice(0, 10) : '';
    dlg.showModal();
  });
  form.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await callFunction('admin', {
        action: 'set_subscription', business_id: editing.business_id, plan: form.elements.plan.value, status: form.elements.status.value,
        period_end: form.elements.period_end.value ? `${form.elements.period_end.value}T23:59:59Z` : undefined,
      });
      dlg.close();
      toast(t('common.saved'), 'success');
      loadSubs(lastFilters);
    } catch (err) { toast(errorMessage(err), 'error'); }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'admin-subscriptions', title: t('admin.subsTitle'), admin: true });
if (ctx) init();
