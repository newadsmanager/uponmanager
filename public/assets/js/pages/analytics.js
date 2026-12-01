// analytics.js — KPIs, daily charts, per-campaign results and the AI optimization log.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { callFunction } from '../api.js';
import { barChart, lineChart, tableView } from '../charts.js';
import { dailySeries, formatDay, kpiTiles, loadDaily, moneyText, pct, rangeDays, totals } from '../performance.js';
import { loadLogs, renderLogs } from '../optimization-log.js';
import { statusBadge } from '../campaigns.js';
import { $, $$, errorMessage, escapeHtml, formatDate, formatNumber, setLoading, t, timeAgo, toast, withSection } from '../ui.js';

let cleanups = [];

async function init(ctx) {
  const businessId = ctx.business.id;
  const { data: campaigns } = await supabase.from('campaigns')
    .select('id, name, objective, status, currency, insights_synced_at').eq('business_id', businessId)
    .neq('status', 'deleted').order('created_at', { ascending: false });
  const list = campaigns ?? [];
  const objectives = new Map(list.map((c) => [c.id, c.objective]));
  const currency = list[0]?.currency || ctx.business.default_currency || 'USD';

  const sel = $('#campaign');
  sel.innerHTML = `<option value="">${escapeHtml(t('analytics.allCampaigns'))}</option>`
    + list.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  const pre = new URLSearchParams(location.search).get('campaign');
  if (pre && objectives.has(pre)) sel.value = pre;

  const synced = list.map((c) => c.insights_synced_at).filter(Boolean).sort().pop();
  $('#synced').textContent = synced ? t('analytics.updated', { when: timeAgo(synced) }) : t('analytics.neverSynced');

  $$('[data-table-toggle]').forEach((btn) => btn.addEventListener('click', () => {
    const tbl = $(`#${btn.dataset.tableToggle}-table`);
    const chart = $(`#${btn.dataset.tableToggle}-chart`);
    tbl.hidden = !tbl.hidden;
    chart.hidden = !tbl.hidden;
    btn.textContent = t(tbl.hidden ? 'analytics.showTable' : 'analytics.showChart');
  }));

  const render = async () => {
    cleanups.forEach((fn) => fn());
    cleanups = [];
    const days = Number($('#range').value);
    const { from, to } = rangeDays(days);
    const campaignId = sel.value || undefined;
    await withSection($('#kpis'), async () => {
      const rows = await loadDaily(businessId, { from, to, campaignId });
      const tot = totals(rows, objectives);
      $('#sim-note').hidden = !tot.simulated;
      $('#kpis').innerHTML = kpiTiles(tot, currency);

      const spend = dailySeries(rows, from, to, (r) => Math.round((Number(r.spend) || 0) * 100));
      const clicks = dailySeries(rows, from, to, (r) => r.clicks || 0);
      const hasData = rows.length > 0;
      const empty = `<p class="chart-empty">${escapeHtml(t('analytics.noData'))}</p>`;

      $('#spend-chart').innerHTML = hasData ? '' : empty;
      $('#clicks-chart').innerHTML = hasData ? '' : empty;
      if (hasData) {
        cleanups.push(lineChart($('#spend-chart'), { points: spend, title: t('analytics.dailySpend'), formatY: (v) => moneyText(Math.round(v), currency), formatX: formatDay }));
        cleanups.push(lineChart($('#clicks-chart'), { points: clicks, title: t('analytics.dailyClicks'), formatY: (v) => formatNumber(Math.round(v)), formatX: formatDay }));
      }
      $('#spend-table').replaceChildren(tableView(spend, [
        { label: t('analytics.date'), value: (p) => formatDay(p.x) }, { label: t('analytics.spend'), value: (p) => moneyText(p.y, currency) }]));
      $('#clicks-table').replaceChildren(tableView(clicks, [
        { label: t('analytics.date'), value: (p) => formatDay(p.x) }, { label: t('analytics.clicks'), value: (p) => formatNumber(p.y) }]));

      // Per campaign
      const per = list.filter((c) => !campaignId || c.id === campaignId).map((c) => {
        const tt = totals(rows.filter((r) => r.campaign_id === c.id), objectives);
        return { ...c, tot: tt };
      }).filter((c) => c.tot.impressions > 0 || c.status === 'active');
      per.sort((a, b) => b.tot.spend_cents - a.tot.spend_cents);
      const bar = $('#bycamp-chart');
      if (per.some((c) => c.tot.spend_cents > 0)) {
        cleanups.push(barChart(bar, { items: per.map((c) => ({ label: c.name, value: c.tot.spend_cents })), title: t('analytics.byCampaign'), formatValue: (v) => moneyText(v, currency) }));
      } else {
        bar.innerHTML = empty;
      }
      $('#bycamp-table').innerHTML = per.length ? `<div class="table-wrap"><table class="table"><thead><tr>
          <th scope="col">${escapeHtml(t('campaign.colName'))}</th><th scope="col">${escapeHtml(t('campaign.colStatus'))}</th>
          <th scope="col">${escapeHtml(t('analytics.spend'))}</th><th scope="col">${escapeHtml(t('analytics.impressions'))}</th>
          <th scope="col">${escapeHtml(t('analytics.clicks'))}</th><th scope="col">${escapeHtml(t('analytics.ctr'))}</th>
          <th scope="col">${escapeHtml(t('analytics.results'))}</th><th scope="col">${escapeHtml(t('analytics.cpr'))}</th></tr></thead>
        <tbody>${per.map((c) => `<tr>
          <td><a href="/dashboard/campaign-details.html?id=${c.id}">${escapeHtml(c.name)}</a></td><td>${statusBadge(c.status)}</td>
          <td class="ltr">${escapeHtml(moneyText(c.tot.spend_cents, currency))}</td><td class="ltr">${formatNumber(c.tot.impressions)}</td>
          <td class="ltr">${formatNumber(c.tot.clicks)}</td><td class="ltr">${escapeHtml(pct(c.tot.ctr))}</td>
          <td>${formatNumber(c.tot.results)} <span class="subtle">${escapeHtml(t(c.objective === 'OUTCOME_AWARENESS' ? 'analytics.resultReach' : 'analytics.resultClicks'))}</span></td>
          <td class="ltr">${escapeHtml(moneyText(c.tot.cpr_cents, currency))}${c.tot.per1000 ? ` <span class="subtle">${escapeHtml(t('analytics.per1000'))}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`
        : `<p class="muted">${escapeHtml(t('analytics.noCampaigns'))}</p>`;
    });

    const logEl = $('#opt-log');
    await withSection(logEl, async () => {
      const logs = await loadLogs(businessId, { campaignId });
      renderLogs(logEl, logs, { onChange: render });
    });
  };

  $('#range').addEventListener('change', render);
  sel.addEventListener('change', render);
  $('#sync-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    setLoading(btn, true);
    try {
      const r = await callFunction('meta-insights', { action: 'sync', campaign_id: sel.value || undefined });
      toast(t('analytics.synced', { n: r.days }), 'success');
      $('#synced').textContent = t('analytics.updated', { when: formatDate(new Date().toISOString(), { timeStyle: 'short' }) });
      await render();
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
    } finally {
      setLoading(btn, false);
    }
  });

  await render();
  if (location.hash === '#optimizations') $('#optimizations').scrollIntoView();
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'analytics', title: t('analytics.title') });
if (ctx) init(ctx);
