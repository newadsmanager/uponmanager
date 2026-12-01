// dashboard.js — usage stats, setup checklist, automation summary, notifications.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { $, escapeHtml, formatMoney, formatNumber, t, timeAgo, toast, errorMessage, withSection } from '../ui.js';


async function init(ctx) {
  const first = (ctx.profile?.full_name || '').split(' ')[0];
  $('#welcome').textContent = first ? t('dashboard.welcomeName', { name: first }) : t('dashboard.welcome');
  if (!ctx.business) {
    $('#main').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(t('common.noBusiness'))}</p></div>`;
    return;
  }
  const businessId = ctx.business.id;

  await Promise.all([
    loadStats(businessId),
    withSection($('#checklist'), () => loadChecklist(ctx), t('dashboard.checking')),
    withSection($('#automation'), () => loadAutomation(businessId)),
    withSection($('#notifications'), () => loadNotifications(ctx.user.id)),
  ]);

  $('#mark-read').addEventListener('click', async () => {
    const { error } = await supabase.from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', ctx.user.id).is('read_at', null);
    if (error) return toast(errorMessage(error), 'error');
    withSection($('#notifications'), () => loadNotifications(ctx.user.id));
  });
}

function statTile(label, value, limit, meta) {
  const pct = limit ? Math.min(100, Math.round((value / limit) * 100)) : 0;
  return `<div class="stat">
    <div class="stat-label">${escapeHtml(label)}</div>
    <div class="stat-value">${formatNumber(value)}${limit ? `<span class="subtle"> / ${formatNumber(limit)}</span>` : ''}</div>
    ${limit ? `<div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${value}" aria-label="${escapeHtml(label)} usage"><span style="width:${pct}%"></span></div>` : ''}
    ${meta ? `<div class="stat-meta">${escapeHtml(meta)}</div>` : ''}
  </div>`;
}

async function loadStats(businessId) {
  const el = $('#stats');
  const { data, error } = await supabase.rpc('get_business_usage', { p_business_id: businessId });
  if (error) {
    el.innerHTML = `<div class="alert alert-danger" style="grid-column:1/-1"><p>${escapeHtml(errorMessage(error))}</p></div>`;
    return;
  }
  const l = data.limits || {};
  el.innerHTML = [
    statTile(t('dashboard.statAdAccounts'), data.selected_ad_accounts, l.ad_accounts),
    statTile(t('dashboard.statCreatives'), data.creatives, null, t('dashboard.statCreativesMeta')),
    statTile(t('dashboard.statCampaigns'), data.campaigns, l.campaigns),
    statTile(t('dashboard.statAi'), data.ai_analyses_this_month, l.ai_analyses, t('dashboard.statAiMeta')),
  ].join('');
}

async function loadChecklist(ctx) {
  const b = ctx.business;
  const [conn, acct, page, rules, creatives] = await Promise.all([
    supabase.from('meta_connections').select('id, is_simulated, status').eq('business_id', b.id),
    supabase.from('ad_accounts').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('is_selected', true),
    supabase.from('facebook_pages').select('id', { count: 'exact', head: true }).eq('business_id', b.id).eq('is_selected', true),
    supabase.from('optimization_rules').select('max_daily_budget_cents, max_monthly_spend_cents').eq('business_id', b.id).maybeSingle(),
    supabase.from('uploaded_creatives').select('id', { count: 'exact', head: true }).eq('business_id', b.id),
  ]);
  for (const r of [conn, acct, page, rules, creatives]) if (r.error) throw r.error;

  if ((conn.data ?? []).some((c) => c.is_simulated)) $('#sim-banner').hidden = false;

  const steps = [
    { done: Boolean(b.category && b.country_code), href: './settings.html#business' },
    { done: (conn.data ?? []).some((c) => c.status === 'active'), href: './connected-accounts.html' },
    { done: acct.count > 0, href: './connected-accounts.html' },
    { done: page.count > 0, href: './connected-accounts.html' },
    { done: Boolean(rules.data?.max_daily_budget_cents && rules.data?.max_monthly_spend_cents), href: './settings.html#automation' },
    { done: creatives.count > 0, href: './creative-library.html' },
  ].map((s, i) => ({ ...s, title: t(`dashboard.s${i + 1}`), text: t(`dashboard.s${i + 1}d`) }));
  const doneCount = steps.filter((s) => s.done).length;
  $('#setup-progress').textContent = t('dashboard.progress', { done: doneCount, total: steps.length });
  $('#setup-progress').className = `badge ${doneCount === steps.length ? 'badge-success' : ''}`;

  $('#checklist').innerHTML = `<ol class="checklist">${steps.map((s) => `
    <li class="${s.done ? 'done' : ''}">
      <span class="check-dot" aria-hidden="true"></span>
      <div><strong>${escapeHtml(s.title)}</strong><span>${escapeHtml(s.text)}</span></div>
      ${s.done ? `<span class="visually-hidden">${escapeHtml(t('common.completed'))}</span>` : `<a class="btn btn-secondary btn-sm" href="${s.href}">${escapeHtml(t('common.start'))}</a>`}
    </li>`).join('')}</ol>`;
}

async function loadAutomation(businessId) {
  const { data: r, error } = await supabase.from('optimization_rules')
    .select('autonomous_publishing_enabled, autonomous_optimization_enabled, max_daily_budget_cents, max_monthly_spend_cents, currency')
    .eq('business_id', businessId).maybeSingle();
  if (error) throw error;
  if (!r) { $('#automation').innerHTML = `<p class="muted">${escapeHtml(t('dashboard.noRules'))}</p>`; return; }
  const onOff = (v) => `<span class="badge ${v ? 'badge-success' : ''}">${escapeHtml(t(v ? 'common.on' : 'common.off'))}</span>`;
  $('#automation').innerHTML = `
    <div class="row-between" style="margin-bottom:var(--space-3)"><span>${escapeHtml(t('dashboard.autoPublishing'))}</span>${onOff(r.autonomous_publishing_enabled)}</div>
    <div class="row-between" style="margin-bottom:var(--space-3)"><span>${escapeHtml(t('dashboard.autoOptimization'))}</span>${onOff(r.autonomous_optimization_enabled)}</div>
    <div class="row-between subtle"><span>${escapeHtml(t('dashboard.dailyCap'))}</span><span class="ltr">${escapeHtml(formatMoney(r.max_daily_budget_cents, r.currency))}</span></div>
    <div class="row-between subtle"><span>${escapeHtml(t('dashboard.monthlyCap'))}</span><span class="ltr">${escapeHtml(formatMoney(r.max_monthly_spend_cents, r.currency))}</span></div>`;
}

async function loadNotifications(userId) {
  const { data, error } = await supabase.from('notifications')
    .select('id, type, title, body, link, read_at, created_at')
    .eq('user_id', userId).order('created_at', { ascending: false }).limit(5);
  if (error) throw error;
  if (!data.length) { $('#notifications').innerHTML = `<p class="muted">${escapeHtml(t('dashboard.caughtUp'))}</p>`; return; }
  $('#notifications').innerHTML = `<ul class="notice-list">${data.map((n) => `
    <li class="${n.read_at ? '' : 'unread'}">
      <strong>${escapeHtml(n.title)}</strong>
      ${n.body ? `<div class="muted">${escapeHtml(n.body)}</div>` : ''}
      <time datetime="${escapeHtml(n.created_at)}">${escapeHtml(timeAgo(n.created_at))}</time>
      ${n.link && n.link.startsWith('/') && !n.link.startsWith('//') ? `<a href="${escapeHtml(n.link)}" class="subtle">${escapeHtml(t('common.open'))}</a>` : ''}
    </li>`).join('')}</ul>`;
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'dashboard', title: t('dashboard.title') });
if (ctx) init(ctx);
