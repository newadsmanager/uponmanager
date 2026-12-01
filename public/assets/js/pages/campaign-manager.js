// campaign-manager.js — list of campaigns with status filter.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { money, objectiveLabel, scheduleText, simBadge, statusBadge } from '../campaigns.js';
import { $, escapeHtml, formatDate, t, withSection } from '../ui.js';


const FILTERS = ['all', 'in_review', 'active', 'ready', 'paused', 'rejected', 'error', 'completed', 'deleted'];

function init(ctx) {
  const filter = $('#status-filter');
  filter.innerHTML = FILTERS.map((s) => `<option value="${s}">${escapeHtml(s === 'all' ? t('campaign.filterAll') : t(`campaign.status.${s}`))}</option>`).join('');
  const load = () => withSection($('#campaigns'), async () => {
    let q = supabase.from('campaigns')
      .select('id, name, status, objective, currency, max_spend_cents, start_time, end_time, is_simulated, created_at')
      .eq('business_id', ctx.business.id).order('created_at', { ascending: false }).limit(100);
    q = filter.value === 'all' ? q.neq('status', 'deleted') : q.eq('status', filter.value);
    const { data, error } = await q;
    if (error) throw error;
    const el = $('#campaigns');
    if (!data.length) {
      el.innerHTML = `<div class="empty"><h3>${escapeHtml(t('campaign.empty'))}</h3><p>${escapeHtml(t('campaign.emptyBody'))}</p>
        <a class="btn btn-primary" href="/dashboard/campaign-create.html">${escapeHtml(t('campaign.newCampaign'))}</a></div>`;
      return;
    }
    el.innerHTML = `<table class="table"><thead><tr>
        <th scope="col">${escapeHtml(t('campaign.colName'))}</th><th scope="col">${escapeHtml(t('campaign.colStatus'))}</th>
        <th scope="col">${escapeHtml(t('campaign.colObjective'))}</th><th scope="col">${escapeHtml(t('campaign.colBudget'))}</th>
        <th scope="col">${escapeHtml(t('campaign.colSchedule'))}</th><th scope="col">${escapeHtml(t('campaign.colCreated'))}</th></tr></thead>
      <tbody>${data.map((c) => `<tr>
        <td><a href="/dashboard/campaign-details.html?id=${c.id}">${escapeHtml(c.name)}</a> ${simBadge(c.is_simulated)}</td>
        <td>${statusBadge(c.status)}</td>
        <td>${escapeHtml(objectiveLabel(c.objective))}</td>
        <td>${money(c.max_spend_cents, c.currency)}</td>
        <td>${c.start_time ? escapeHtml(scheduleText(c.start_time, c.end_time)) : '—'}</td>
        <td>${escapeHtml(formatDate(c.created_at, { dateStyle: 'medium' }))}</td>
      </tr>`).join('')}</tbody></table>`;
  });
  filter.addEventListener('change', load);
  load();
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'campaign-manager', title: t('campaign.managerTitle') });
if (ctx) init(ctx);
