// billing.js — current plan, usage, plan picker (monthly / yearly), payment method,
// checkout hand-off and the return from the provider.
//
// The browser never decides that a payment succeeded: after returning from a provider
// it asks the server ("status"), which re-checks with the provider's API.
import { bootPage } from '../app.js';
import { callFunction } from '../api.js';
import { supabase } from '../supabase.js';
import { hasRole } from '../business.js';
import { getLang } from '../i18n.js';
import {
  $, $$, confirmDialog, errorMessage, escapeHtml, formatDate, formatNumber, safeUrl, setLoading, t, toast, withSection,
} from '../ui.js';

const PROVIDER_INFO = {
  qicard: { name: 'Qi Card', hint: 'billing.hintCard' },
  fib: { name: 'FIB', hint: 'billing.hintFib' },
  zaincash: { name: 'ZainCash', hint: 'billing.hintWallet' },
  stripe: { name: 'Stripe', hint: 'billing.hintStripe' },
  paypal: { name: 'PayPal', hint: 'billing.hintPaypal' },
  bank_transfer: { name: '', hint: 'billing.hintBank' },
  simulated: { name: '', hint: 'billing.hintSim' },
};
const STATUS_BADGE = {
  pending: 'badge-warning', awaiting_confirmation: 'badge-warning', paid: 'badge-success',
  failed: 'badge-danger', canceled: '', expired: '',
};
const state = { period: 'monthly', options: null, plan: null, ctx: null, poll: null };

function providerName(id) {
  if (id === 'bank_transfer') return t('billing.bankTransfer');
  if (id === 'simulated') return t('billing.simulatedPayment');
  return PROVIDER_INFO[id]?.name ?? id;
}

/** Amounts are whole currency units (IQD has no minor unit). */
function money(amount, currency) {
  if (amount === null || amount === undefined) return '—';
  const digits = currency === 'IQD' ? 0 : 2;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: digits, minimumFractionDigits: digits }).format(amount);
  } catch { return `${amount} ${currency}`; }
}

function price(plan, currency) {
  const monthly = currency === 'IQD' ? plan.price_iqd : plan.price_usd;
  if (!monthly) return null;
  return state.period === 'yearly' ? monthly * (state.options?.yearly_months_charged ?? 10) : monthly;
}

function statusBadge(status) {
  return `<span class="badge ${STATUS_BADGE[status] ?? ''}">${escapeHtml(t(`billing.status.${status}`))}</span>`;
}

// --------------------------------------------------------------------------
async function init(ctx) {
  state.ctx = ctx;
  if (!ctx.business) { $('#main').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(t('common.noBusiness'))}</p></div>`; return; }
  renderCurrent(ctx);
  withSection($('#usage'), () => loadUsage(ctx.business.id));
  withSection($('#orders'), loadOrders);

  try {
    state.options = await callFunction('billing', { action: 'options' });
  } catch (err) {
    $('#plans').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(err))}</p></div>`;
    return;
  }
  renderPlans();

  $$('[data-period]').forEach((b) => b.addEventListener('click', () => {
    state.period = b.dataset.period;
    $$('[data-period]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderPlans();
    if (state.plan) renderMethods();
  }));
  $('#pay-cancel').addEventListener('click', () => { state.plan = null; $('#pay-card').hidden = true; });
  $('#pay-form').addEventListener('submit', startCheckout);

  // Returning from a provider, or reopening an order.
  const params = new URLSearchParams(location.search);
  const orderId = params.get('order');
  if (orderId) {
    if (params.get('return') === 'cancel') toast(t('billing.returnedCancel'), 'info');
    await checkOrder(orderId, { announce: true });
  } else {
    await showOpenOrder();
  }
}

function renderCurrent(ctx) {
  const s = ctx.subscription ?? {};
  const plan = s.plan ?? 'trial';
  const end = plan === 'trial' ? s.trial_ends_at : s.current_period_end;
  const active = ['active', 'trialing'].includes(s.status) && (!end || new Date(end) > new Date());
  $('#current').innerHTML = `
    <div class="row-between" style="margin-bottom:var(--space-3)">
      <strong style="font-size:var(--text-xl)">${escapeHtml(t(`plans.${plan}`))}</strong>
      <span class="badge ${active ? 'badge-success' : 'badge-warning'}">${escapeHtml(t(active ? 'billing.active' : 'billing.expired'))}</span>
    </div>
    ${end ? `<p class="muted">${escapeHtml(t(active ? (plan === 'trial' ? 'common.trialEnds' : 'billing.validUntil') : 'billing.endedOn', { date: formatDate(end, { dateStyle: 'long' }) }))}</p>` : ''}
    <p class="hint">${escapeHtml(t('billing.prepaidNote'))}</p>
    ${!hasRole(ctx.role, 'owner') ? `<p class="hint">${escapeHtml(t('billing.ownerOnly'))}</p>` : ''}`;
}

async function loadUsage(businessId) {
  const { data, error } = await supabase.rpc('get_business_usage', { p_business_id: businessId });
  if (error) throw error;
  const l = data.limits || {};
  const rows = [
    ['billing.limitAdAccounts', data.selected_ad_accounts, l.ad_accounts],
    ['billing.limitCampaigns', data.campaigns, l.campaigns],
    ['billing.limitAnalyses', data.ai_analyses_this_month, l.ai_analyses],
    ['billing.limitOptimizations', data.optimizations_this_month ?? 0, l.optimizations],
  ];
  $('#usage').innerHTML = rows.map(([k, v, max]) => {
    const pct = max ? Math.min(100, Math.round((v / max) * 100)) : 0;
    return `<div style="margin-bottom:var(--space-3)">
      <div class="row-between"><span>${escapeHtml(t(k))}</span><span class="subtle">${formatNumber(v)} / ${max ? formatNumber(max) : '∞'}</span></div>
      <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${max ?? 0}" aria-valuenow="${v}" aria-label="${escapeHtml(t(k))}"><span style="width:${pct}%"></span></div>
    </div>`;
  }).join('');
}

function renderPlans() {
  const o = state.options;
  const currentPlan = state.ctx.subscription?.plan;
  const currencies = [...new Set(o.providers.map((p) => p.currency))];
  const canBuy = hasRole(state.ctx.role, 'owner');
  $('#yearly-note').hidden = state.period !== 'yearly';
  $('#yearly-note').textContent = t('billing.yearlyNote', { months: o.yearly_months_charged });
  $('#plans').innerHTML = o.plans.map((p) => {
    const prices = currencies.map((c) => price(p, c)).map((v, i) => (v ? money(v, currencies[i]) : null)).filter(Boolean);
    const isCurrent = p.id === currentPlan;
    return `<article class="plan-card ${isCurrent ? 'is-current' : ''}">
      <h3>${escapeHtml(t(`plans.${p.id}`))}</h3>
      <div class="plan-price ltr">${escapeHtml(prices[0] ?? '—')} <small>/ ${escapeHtml(t(state.period === 'yearly' ? 'billing.perYear' : 'billing.perMonth'))}</small></div>
      ${prices[1] ? `<div class="subtle ltr">${escapeHtml(prices[1])}</div>` : ''}
      <ul>
        <li>${escapeHtml(t('billing.featAccounts', { n: formatNumber(p.ad_accounts) }))}</li>
        <li>${escapeHtml(t('billing.featCampaigns', { n: formatNumber(p.campaigns) }))}</li>
        <li>${escapeHtml(t('billing.featAnalyses', { n: formatNumber(p.ai_analyses) }))}</li>
        <li>${escapeHtml(t('billing.featOptimizations', { n: formatNumber(p.optimizations) }))}</li>
        <li>${escapeHtml(t('billing.featUsers', { n: formatNumber(p.users) }))}</li>
      </ul>
      <button type="button" class="btn ${isCurrent ? 'btn-secondary' : 'btn-primary'}" data-plan="${escapeHtml(p.id)}" ${canBuy && o.providers.length ? '' : 'disabled'}>
        ${escapeHtml(t(isCurrent ? 'billing.renew' : 'billing.select'))}
      </button>
    </article>`;
  }).join('');
  if (!o.providers.length) {
    $('#plans').insertAdjacentHTML('beforebegin', `<div class="alert alert-warning" style="margin-bottom:var(--space-4)"><p>${escapeHtml(t('billing.noProviders'))}</p></div>`);
  }
  $$('[data-plan]').forEach((b) => b.addEventListener('click', () => {
    state.plan = o.plans.find((p) => p.id === b.dataset.plan);
    renderMethods();
    $('#pay-card').hidden = false;
    $('#pay-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}

function renderMethods() {
  const p = state.plan;
  $('#pay-summary').innerHTML = escapeHtml(t('billing.summary', {
    plan: t(`plans.${p.id}`), period: t(state.period === 'yearly' ? 'billing.yearly' : 'billing.monthly'),
  }));
  const prev = $('#methods input:checked')?.value;
  $('#methods').innerHTML = state.options.providers.map((pr, i) => {
    const amount = price(p, pr.currency);
    return `<label class="method">
      <input type="radio" name="provider" value="${escapeHtml(pr.id)}" ${amount ? '' : 'disabled'} ${(prev ? prev === pr.id : i === 0) && amount ? 'checked' : ''} required>
      <div><strong>${escapeHtml(providerName(pr.id))}</strong>
        <span class="ltr">${escapeHtml(amount ? money(amount, pr.currency) : t('billing.noPrice'))}</span>
        <span style="display:block">${escapeHtml(t(PROVIDER_INFO[pr.id]?.hint ?? ''))}</span></div>
    </label>`;
  }).join('');
}

async function startCheckout(e) {
  e.preventDefault();
  const provider = $('#methods input:checked')?.value;
  if (!provider) return toast(t('billing.pickMethod'), 'error');
  const btn = e.submitter ?? $('#pay-form [type="submit"]');
  setLoading(btn, true);
  try {
    const { order } = await callFunction('billing', { action: 'checkout', plan: state.plan.id, period: state.period, provider });
    if (order.checkout_url) {
      const url = safeUrl(order.checkout_url);
      if (!url) throw new Error(t('billing.badUrl'));
      location.assign(url); // provider's hosted page
      return;
    }
    $('#pay-card').hidden = true;
    history.replaceState(null, '', `?order=${order.id}`);
    renderOrderPanel(order);
    $('#order-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(errorMessage(err), 'error');
  } finally {
    setLoading(btn, false);
  }
}

// --------------------------------------------------------------------------
// Open order panel (FIB QR, bank transfer, return from provider)
// --------------------------------------------------------------------------
async function showOpenOrder() {
  if (!hasRole(state.ctx.role, 'admin')) return;
  const { data } = await supabase.from('payment_orders').select('*')
    .eq('business_id', state.ctx.business.id).in('status', ['pending', 'awaiting_confirmation'])
    .order('created_at', { ascending: false }).limit(1);
  if (data?.[0]) renderOrderPanel(data[0]);
}

async function checkOrder(id, { announce = false } = {}) {
  try {
    const { order } = await callFunction('billing', { action: 'status', order_id: id });
    renderOrderPanel(order);
    if (order.status === 'paid') {
      if (announce) toast(t('billing.paidToast'), 'success');
      setTimeout(() => location.assign('/dashboard/billing.html'), announce ? 1500 : 0);
    }
    return order;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return null;
  }
}

function renderOrderPanel(order) {
  const panel = $('#order-panel');
  clearInterval(state.poll);
  if (!order || ['canceled', 'expired'].includes(order.status) && !new URLSearchParams(location.search).get('order')) { panel.hidden = true; return; }
  const d = order.provider_data ?? {};
  const lang = getLang();
  const open = ['pending', 'awaiting_confirmation'].includes(order.status);
  let body = '';

  if (order.provider === 'fib' && open) {
    const qr = typeof d.qr_code === 'string' && d.qr_code.startsWith('data:image/') ? d.qr_code : null;
    const links = [['billing.fibPersonal', d.personal_app_link], ['billing.fibBusiness', d.business_app_link]]
      .map(([k, u]) => [k, safeUrl(u)]).filter(([, u]) => u);
    body = `<div class="qr-box">
      ${qr ? `<img src="${escapeHtml(qr)}" alt="${escapeHtml(t('billing.fibQrAlt'))}">` : ''}
      <p>${escapeHtml(t('billing.fibScan'))}</p>
      ${d.readable_code ? `<div class="code-pill">${escapeHtml(d.readable_code)}</div>` : ''}
      <div class="row">${links.map(([k, u]) => `<a class="btn btn-secondary btn-sm" href="${escapeHtml(u)}" rel="noopener">${escapeHtml(t(k))}</a>`).join('')}</div>
    </div>`;
  } else if (order.provider === 'bank_transfer' && open) {
    const instructions = d.instructions?.[lang] ?? d.instructions?.en ?? '';
    body = `<p dir="auto">${escapeHtml(instructions)}</p>
      <p>${escapeHtml(t('billing.bankAmount'))} <strong class="ltr">${escapeHtml(money(order.amount, order.currency))}</strong></p>
      <p>${escapeHtml(t('billing.bankReference'))}</p>
      <div class="code-pill" style="display:inline-block">${escapeHtml(order.provider_ref ?? d.reference ?? '')}</div>
      <p class="hint" style="margin-top:var(--space-3)">${escapeHtml(t('billing.bankHint'))}</p>`;
  } else if (order.provider === 'simulated' && open) {
    body = `<div class="alert alert-info"><p>${escapeHtml(t('billing.simNote'))}</p></div>
      <button type="button" class="btn btn-primary" data-sim-pay data-min-role="owner">${escapeHtml(t('billing.simPay'))}</button>`;
  } else if (open) {
    body = `<p>${escapeHtml(t('billing.waiting'))}</p>
      ${safeUrl(order.checkout_url) ? `<a class="btn btn-secondary btn-sm" href="${escapeHtml(safeUrl(order.checkout_url))}">${escapeHtml(t('billing.reopen'))}</a>` : ''}`;
  } else if (order.status === 'paid') {
    body = `<div class="alert alert-success"><p>${escapeHtml(t('billing.paidToast'))}</p></div>`;
  } else {
    body = `<p class="muted">${escapeHtml(t('billing.notPaid'))}</p>`;
  }

  panel.className = 'card order-panel';
  panel.hidden = false;
  panel.innerHTML = `
    <div class="card-header">
      <h2>${escapeHtml(t('billing.orderTitle', { plan: t(`plans.${order.plan}`) }))} · <span class="ltr">${escapeHtml(money(order.amount, order.currency))}</span></h2>
      ${statusBadge(order.status)}
    </div>
    <div class="card-body">
      <p class="subtle">${escapeHtml(providerName(order.provider))} · ${escapeHtml(t(order.period === 'yearly' ? 'billing.yearly' : 'billing.monthly'))} · ${escapeHtml(formatDate(order.created_at))}</p>
      ${body}
      ${open ? `<div class="form-actions">
        ${order.provider !== 'bank_transfer' ? `<button type="button" class="btn btn-secondary" data-check>${escapeHtml(t('billing.checkStatus'))}</button>` : ''}
        <button type="button" class="btn btn-ghost" data-cancel-order data-min-role="owner">${escapeHtml(t('billing.cancelOrder'))}</button>
      </div>` : ''}
    </div>`;

  panel.querySelector('[data-check]')?.addEventListener('click', async (e) => {
    setLoading(e.currentTarget, true);
    const o = await checkOrder(order.id, { announce: true });
    if (o && o.status === 'pending') toast(t('billing.stillPending'), 'info');
  });
  panel.querySelector('[data-cancel-order]')?.addEventListener('click', async () => {
    if (!await confirmDialog({ title: t('billing.cancelOrder'), message: t('billing.cancelConfirm'), danger: true })) return;
    try {
      const { order: o } = await callFunction('billing', { action: 'cancel', order_id: order.id });
      history.replaceState(null, '', location.pathname);
      renderOrderPanel(o);
      withSection($('#orders'), loadOrders);
    } catch (err) { toast(errorMessage(err), 'error'); }
  });
  panel.querySelector('[data-sim-pay]')?.addEventListener('click', async (e) => {
    setLoading(e.currentTarget, true);
    try {
      const { order: o } = await callFunction('billing', { action: 'simulate_pay', order_id: order.id });
      renderOrderPanel(o);
      toast(t('billing.paidToast'), 'success');
      setTimeout(() => location.assign('/dashboard/billing.html'), 1200);
    } catch (err) { toast(errorMessage(err), 'error'); setLoading(e.currentTarget, false); }
  });
  if (!hasRole(state.ctx.role, 'owner')) panel.querySelectorAll('[data-min-role="owner"]').forEach((b) => { b.disabled = true; });

  // FIB has no redirect: poll every 5 s for up to 10 minutes while the QR is on screen.
  if (order.provider === 'fib' && open) {
    let n = 0;
    state.poll = setInterval(async () => {
      if (++n > 120 || document.hidden) { if (n > 120) clearInterval(state.poll); return; }
      try {
        const { order: o } = await callFunction('billing', { action: 'status', order_id: order.id });
        if (o.status !== 'pending') { renderOrderPanel(o); if (o.status === 'paid') { toast(t('billing.paidToast'), 'success'); setTimeout(() => location.assign('/dashboard/billing.html'), 1500); } }
      } catch { /* keep polling */ }
    }, 5000);
  }
}

async function loadOrders() {
  const el = $('#orders');
  if (!hasRole(state.ctx.role, 'admin')) { el.innerHTML = `<p class="muted">${escapeHtml(t('billing.ownerOnly'))}</p>`; return; }
  const { data, error } = await supabase.from('payment_orders')
    .select('id, plan, period, provider, amount, currency, status, created_at, paid_at')
    .eq('business_id', state.ctx.business.id).order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  if (!data.length) { el.innerHTML = `<p class="empty">${escapeHtml(t('billing.noOrders'))}</p>`; return; }
  el.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr>
      <th scope="col">${escapeHtml(t('billing.colDate'))}</th><th scope="col">${escapeHtml(t('billing.colPlan'))}</th>
      <th scope="col">${escapeHtml(t('billing.colMethod'))}</th><th scope="col">${escapeHtml(t('billing.colAmount'))}</th>
      <th scope="col">${escapeHtml(t('billing.colStatus'))}</th><th scope="col"><span class="sr-only">${escapeHtml(t('common.open'))}</span></th></tr></thead>
    <tbody>${data.map((o) => `<tr>
      <td>${escapeHtml(formatDate(o.created_at))}</td>
      <td>${escapeHtml(t(`plans.${o.plan}`))} · ${escapeHtml(t(o.period === 'yearly' ? 'billing.yearly' : 'billing.monthly'))}</td>
      <td>${escapeHtml(providerName(o.provider))}</td>
      <td class="ltr num">${escapeHtml(money(Number(o.amount), o.currency))}</td>
      <td>${statusBadge(o.status)}</td>
      <td>${['pending', 'awaiting_confirmation'].includes(o.status) ? `<a href="?order=${o.id}">${escapeHtml(t('common.open'))}</a>` : ''}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'billing', title: t('billing.title') });
if (ctx) init(ctx);
