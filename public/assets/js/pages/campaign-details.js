// campaign-details.js — one campaign: status, actions, audience, ad preview.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { CONFIG } from '../config.js';
import { callFunction } from '../api.js';
import { campaignAction, money, objectiveLabel, scheduleText, simBadge, statusBadge } from '../campaigns.js';
import { $, confirmDialog, errorMessage, escapeHtml, formatDate, formatMoney, safeUrl, setLoading, t, toast, withSection } from '../ui.js';
import { lineChart } from '../charts.js';
import { dailySeries, formatDay, kpiTiles, loadDaily, moneyText, totals, ymd } from '../performance.js';
import { loadLogs, renderLogs } from '../optimization-log.js';

let chartCleanup = null;


const STEP_LABEL = { media: 'media', campaign: 'campaign', adset: 'ad set', creative: 'creative', ad: 'ad' };
let current = null; // campaign currently shown

async function init(ctx) {
  const id = new URLSearchParams(location.search).get('id') || '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) return notFound();

  const { data: first, error } = await supabase.from('campaigns').select('id, status, build_state').eq('id', id).maybeSingle();
  if (error || !first) return notFound();

  // Keep review status fresh without a click.
  if (['in_review', 'active'].includes(first.status) && first.build_state?.campaign_id) {
    try { await campaignAction('refresh', id); } catch (e) { console.warn('refresh failed', e); }
  }
  await render(id);

  $('#optimize-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    setLoading(btn, true);
    try {
      const { log } = await callFunction('ai-optimization', { action: 'run', campaign_id: id });
      toast(t(`optimization.state.${log?.state ?? 'skipped'}`), 'info');
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
    }
    setLoading(btn, false);
    await renderPerformance(current);
  });

  $('#c-actions').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const c = current;
    if (action === 'delete' && !(await confirmDialog({ title: t('campaign.deleteTitle'), message: t('campaign.deleteBody'), confirmText: t('campaign.delete'), danger: true }))) return;
    if (action === 'publish' && !(await confirmDialog({
      title: t('campaign.publishTitle'),
      message: t('campaign.publishBody', { amount: formatMoney(c.max_spend_cents, c.currency) }),
      confirmText: t('campaign.publish'),
    }))) return;

    setLoading(btn, true);
    try {
      if (action === 'resume_build') {
        const res = await callFunction('meta-campaigns', { action: 'create', campaign_id: id });
        toast(res.pending === 'video_processing' ? t('wizard.videoProcessing') : t('wizard.created'), res.pending ? 'info' : 'success', 8000);
      } else {
        await campaignAction(action, id);
        const msg = { publish: 'campaign.published', pause: 'campaign.paused', delete: 'campaign.deleted', refresh: 'campaign.refreshed' }[action];
        toast(t(msg), 'success');
      }
    } catch (err) {
      toast(errorMessage(err), 'error', 10000);
    }
    await render(id);
  });
}

function notFound() {
  $('#main').innerHTML = `<div class="empty"><h3>${escapeHtml(t('campaign.notFound'))}</h3>
    <a class="btn btn-secondary" href="/dashboard/campaign-manager.html">${escapeHtml(t('campaign.managerTitle'))}</a></div>`;
}

function actionButtons(c) {
  const b = (action, key, cls = 'btn-secondary') => `<button type="button" class="btn ${cls}" data-action="${action}">${escapeHtml(t(key))}</button>`;
  const out = [];
  if (['ready', 'paused'].includes(c.status)) out.push(b('publish', c.status === 'paused' ? 'campaign.resume' : 'campaign.publish', 'btn-primary'));
  if (['in_review', 'active'].includes(c.status)) out.push(b('pause', 'campaign.pause'));
  if (['publishing', 'error'].includes(c.status)) out.push(b('resume_build', 'campaign.resumeSetup', 'btn-primary'));
  if (c.build_state?.campaign_id && !['deleted', 'publishing'].includes(c.status)) out.push(b('refresh', 'campaign.refresh', 'btn-ghost'));
  if (c.status !== 'deleted') out.push(b('delete', 'campaign.delete', 'btn-danger'));
  return out.join('');
}

async function render(id) {
  const { data: c, error } = await supabase.from('campaigns')
    .select('*, ad_accounts(name, meta_ad_account_id), facebook_pages(name), instagram_accounts(username), uploaded_creatives(storage_path, media_type, file_name)')
    .eq('id', id).maybeSingle();
  if (error || !c) return notFound();
  current = c;
  const cfg = c.config || {};
  document.title = `${c.name} · ${t('common.appName')}`;

  $('#c-name').textContent = c.name;
  $('#c-badges').innerHTML = `${statusBadge(c.status)} ${simBadge(c.is_simulated)}`;
  $('#c-actions').innerHTML = actionButtons(c);

  // Alerts
  const alerts = [];
  if (c.is_simulated) alerts.push(`<div class="alert alert-sim"><p>${escapeHtml(t('campaign.simulatedNote'))}</p></div>`);
  if (c.last_error && ['error', 'publishing'].includes(c.status)) {
    const msg = c.last_error.code === 'video_processing' ? t('wizard.videoProcessing')
      : t('campaign.buildError', { step: STEP_LABEL[c.last_error.step] || c.last_error.step, message: errorMessage({ code: c.last_error.code, message: c.last_error.message }) });
    alerts.push(`<div class="alert ${c.last_error.code === 'video_processing' ? 'alert-info' : 'alert-danger'}"><p>${escapeHtml(msg)}</p></div>`);
  }
  if (['ready', 'in_review'].includes(c.status)) alerts.push(`<div class="alert alert-info"><p>${escapeHtml(t('campaign.reviewNotice'))}</p></div>`);
  $('#c-alerts').innerHTML = alerts.join('');

  // Overview
  const b = cfg.budget || {};
  $('#c-overview').innerHTML = `<dl class="kv">
    <dt>${escapeHtml(t('wizard.objective'))}</dt><dd>${escapeHtml(objectiveLabel(c.objective))}</dd>
    <dt>${escapeHtml(t('wizard.optimization'))}</dt><dd>${escapeHtml(cfg.optimization_goal ? t(`wizard.goals.${cfg.optimization_goal}`) : '—')}</dd>
    <dt>${escapeHtml(t('wizard.dailyAvg'))}</dt><dd>${b.daily_budget_cents ? money(b.daily_budget_cents, c.currency) : '—'}</dd>
    <dt>${escapeHtml(t('wizard.maxTotal'))}</dt><dd><strong>${money(c.max_spend_cents, c.currency)}</strong></dd>
    <dt>${escapeHtml(t('campaign.colSchedule'))}</dt><dd>${c.start_time ? escapeHtml(scheduleText(c.start_time, c.end_time)) : '—'}</dd>
    <dt>${escapeHtml(t('wizard.adAccount'))}</dt><dd>${escapeHtml(c.ad_accounts?.name || '—')}</dd>
    <dt>${escapeHtml(t('wizard.page'))}</dt><dd>${escapeHtml(c.facebook_pages?.name || '—')}${c.instagram_accounts?.username ? ` · <span class="ltr">@${escapeHtml(c.instagram_accounts.username)}</span>` : ''}</dd>
    <dt>${escapeHtml(t('campaign.colCreated'))}</dt><dd>${escapeHtml(formatDate(c.created_at))}</dd>
    <dt>${escapeHtml(t('campaign.publishedAt'))}</dt><dd>${escapeHtml(formatDate(c.published_at))}</dd>
    <dt>${escapeHtml(t('campaign.metaId'))}</dt><dd class="mono">${escapeHtml(c.meta_campaign_id || '—')}</dd>
    <dt>${escapeHtml(t('campaign.metaStatus'))}</dt><dd class="mono">${escapeHtml(c.meta_effective_status || '—')}</dd>
    <dt>${escapeHtml(t('campaign.lastSynced'))}</dt><dd>${escapeHtml(formatDate(c.last_synced_at))}</dd>
  </dl>`;

  // Audience
  const tg = cfg.targeting || {};
  const genders = tg.genders?.[0] === 1 ? t('wizard.genderMale') : tg.genders?.[0] === 2 ? t('wizard.genderFemale') : t('wizard.genderAll');
  const loc = tg.cities?.length ? tg.cities.map((x) => x.name).join(', ') : (tg.countries || []).join(', ');
  const pl = cfg.placements?.mode === 'advantage_plus' ? t('wizard.placementsAuto') : (cfg.placements?.publisher_platforms || []).join(' + ');
  $('#c-audience').innerHTML = `<dl class="kv">
    <dt>${escapeHtml(t('wizard.location'))}</dt><dd class="ltr">${escapeHtml(loc || '—')}</dd>
    <dt>${escapeHtml(t('wizard.ages'))}</dt><dd class="ltr">${tg.age_min ?? '—'}–${tg.age_max ?? '—'}</dd>
    <dt>${escapeHtml(t('wizard.gender'))}</dt><dd>${escapeHtml(genders)}</dd>
    <dt>${escapeHtml(t('wizard.interests'))}</dt><dd>${tg.interests?.length ? `<span class="chips">${tg.interests.map((i) => `<span class="badge">${escapeHtml(i.name)}</span>`).join('')}</span>` : escapeHtml(t('wizard.noInterests'))}</dd>
    <dt>${escapeHtml(t('wizard.placements'))}</dt><dd>${escapeHtml(pl || '—')}</dd>
  </dl>${cfg.audience_strategy ? `<p class="muted" dir="auto" style="margin-top:var(--space-4)">${escapeHtml(cfg.audience_strategy)}</p>` : ''}`;

  // Ad
  const { data: sets } = await supabase.from('ad_sets').select('id').eq('campaign_id', c.id);
  const { data: ads } = sets?.length
    ? await supabase.from('advertisements').select('review_status, rejection_reasons').in('ad_set_id', sets.map((s) => s.id)).limit(1)
    : { data: [] };
  const ad = ads?.[0];
  const cr = cfg.creative || {};
  let mediaUrl = '';
  if (c.uploaded_creatives?.storage_path) {
    const { data: s } = await supabase.storage.from(CONFIG.STORAGE_BUCKET).createSignedUrl(c.uploaded_creatives.storage_path, 3600);
    mediaUrl = safeUrl(s?.signedUrl || '');
  }
  const media = !mediaUrl ? '' : c.uploaded_creatives.media_type === 'video'
    ? `<video src="${escapeHtml(mediaUrl)}" controls muted playsinline preload="metadata"></video>` : `<img src="${escapeHtml(mediaUrl)}" alt="">`;
  let host = '';
  try { host = new URL(cr.destination_url).hostname.toUpperCase(); } catch { /* ignore */ }
  renderPerformance(c);

  $('#c-ad').innerHTML = `
    <div class="ad-preview">
      <div class="ad-head"><span class="avatar">${escapeHtml((c.facebook_pages?.name || 'A')[0])}</span>${escapeHtml(c.facebook_pages?.name || '')}</div>
      <div class="ad-text" dir="auto">${escapeHtml(cr.primary_text || '')}</div>
      <div class="ad-media">${media}</div>
      <div class="ad-foot"><div><span class="ltr">${escapeHtml(host)}</span><strong dir="auto">${escapeHtml(cr.headline || '')}</strong><span dir="auto">${escapeHtml(cr.description || '')}</span></div>
        <span class="btn btn-secondary btn-sm">${escapeHtml(cr.call_to_action ? t(`wizard.cta.${cr.call_to_action}`) : '')}</span></div>
    </div>
    <dl class="kv" style="margin-top:var(--space-5)">
      <dt>${escapeHtml(t('campaign.destination'))}</dt><dd class="ltr">${cr.destination_url ? `<a href="${escapeHtml(safeUrl(cr.destination_url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(cr.destination_url)}</a>` : '—'}</dd>
      <dt>${escapeHtml(t('campaign.reviewStatus'))}</dt><dd class="mono">${escapeHtml(ad?.review_status || '—')}</dd>
      ${ad?.rejection_reasons ? `<dt>${escapeHtml(t('campaign.rejection'))}</dt><dd><pre class="mono" style="white-space:pre-wrap;margin:0">${escapeHtml(JSON.stringify(ad.rejection_reasons, null, 2))}</pre></dd>` : ''}
    </dl>`;
}

async function renderPerformance(c) {
  chartCleanup?.();
  chartCleanup = null;
  $('#perf-link').href = `/dashboard/analytics.html?campaign=${c.id}`;
  $('#optimize-btn').hidden = c.status !== 'active';
  await withSection($('#perf-kpis'), async () => {
    const from = (c.published_at ?? c.start_time ?? c.created_at).slice(0, 10);
    const endDay = c.end_time && c.end_time < new Date().toISOString() ? c.end_time : new Date().toISOString();
    const to = ymd(new Date(endDay));
    const rows = await loadDaily(c.business_id, { from, to, campaignId: c.id });
    $('#perf-kpis').innerHTML = kpiTiles(totals(rows, new Map([[c.id, c.objective]])), c.currency, { compact: true });
    if (rows.length) {
      $('#perf-chart').innerHTML = '';
      chartCleanup = lineChart($('#perf-chart'), {
        points: dailySeries(rows, from, to, (r) => Math.round((Number(r.spend) || 0) * 100)),
        title: t('analytics.dailySpend'), height: 180,
        formatY: (v) => moneyText(Math.round(v), c.currency), formatX: formatDay,
      });
    } else {
      $('#perf-chart').innerHTML = `<p class="chart-empty">${escapeHtml(t(['ready', 'in_review', 'publishing'].includes(c.status) ? 'analytics.waitingApproval' : 'analytics.noData'))}</p>`;
    }
  });
  await withSection($('#c-opt'), async () => {
    const logs = await loadLogs(c.business_id, { campaignId: c.id, limit: 10 });
    renderLogs($('#c-opt'), logs, { showCampaign: false, onChange: () => render(c.id) });
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'campaign-manager', title: t('campaign.detailsTitle') });
if (ctx) init(ctx);
