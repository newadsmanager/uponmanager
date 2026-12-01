/**
 * optimization-log.js — renders AI optimization decisions (executed, proposed,
 * applied, dismissed, skipped, failed) with Apply / Dismiss for proposals.
 */
import { supabase } from './supabase.js';
import { callFunction } from './api.js';
import { confirmDialog, errorMessage, escapeHtml, formatDate, formatMoney, setLoading, t, toast } from './ui.js';

const STATE_CLASS = { executed: 'badge-success', applied: 'badge-success', proposed: 'badge-warning', dismissed: '', skipped: '', failed: 'badge-danger' };

export async function loadLogs(businessId, { campaignId, limit = 30 } = {}) {
  let q = supabase.from('optimization_logs')
    .select('id, campaign_id, action, state, reason, ai_rationale, before_state, after_state, proposed_change, is_simulated, error_message, created_at, campaigns(name, currency)')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(limit);
  if (campaignId) q = q.eq('campaign_id', campaignId);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

function changeText(log) {
  const cur = log.campaigns?.currency || 'USD';
  const before = log.before_state?.lifetime_budget_cents;
  const after = log.after_state?.lifetime_budget_cents ?? log.proposed_change?.new_lifetime_budget_cents;
  if (['increase_budget', 'decrease_budget'].includes(log.action) && before && after) {
    const iso = (v) => `\u2066${formatMoney(v, cur)}\u2069`; // keep "$560.00" left-to-right inside Arabic text
    return t('optimization.budgetChange', { before: iso(before), after: iso(after) });
  }
  return '';
}

export function renderLogs(container, logs, { showCampaign = true, onChange } = {}) {
  if (!logs.length) {
    container.innerHTML = `<p class="muted">${escapeHtml(t('optimization.empty'))}</p>`;
    return;
  }
  container.innerHTML = `<ul class="opt-list">${logs.map((l) => {
    const reasonKey = `optimization.reason.${l.reason}`;
    const reason = t(reasonKey) === reasonKey ? l.reason : t(reasonKey);
    const change = changeText(l);
    return `<li class="opt-item">
      <div>
        <div class="title">${escapeHtml(t(`optimization.action.${l.action}`))}
          <span class="badge ${STATE_CLASS[l.state] ?? ''}">${escapeHtml(t(`optimization.state.${l.state}`))}</span>
          ${l.is_simulated ? `<span class="badge badge-sim">${escapeHtml(t('common.simulated'))}</span>` : ''}</div>
        <div class="meta">${escapeHtml(formatDate(l.created_at))}${showCampaign && l.campaigns?.name ? ` · <a href="/dashboard/campaign-details.html?id=${l.campaign_id}">${escapeHtml(l.campaigns.name)}</a>` : ''}</div>
        <p>${escapeHtml(reason)}${change ? ` · ${escapeHtml(change)}` : ''}</p>
        ${l.ai_rationale ? `<p dir="auto">${escapeHtml(l.ai_rationale)}</p>` : ''}
        ${l.error_message ? `<p style="color:var(--color-danger)">${escapeHtml(l.error_message)}</p>` : ''}
      </div>
      <div class="actions">${l.state === 'proposed' ? `
        <button type="button" class="btn btn-primary btn-sm" data-opt="apply" data-id="${l.id}">${escapeHtml(t('optimization.apply'))}</button>
        <button type="button" class="btn btn-ghost btn-sm" data-opt="dismiss" data-id="${l.id}">${escapeHtml(t('optimization.dismiss'))}</button>` : ''}
      </div>
    </li>`;
  }).join('')}</ul>`;

  container.querySelectorAll('[data-opt]').forEach((btn) => btn.addEventListener('click', async () => {
    const action = btn.dataset.opt;
    if (action === 'apply' && !(await confirmDialog({ title: t('optimization.applyTitle'), message: t('optimization.applyBody'), confirmText: t('optimization.apply') }))) return;
    setLoading(btn, true);
    try {
      await callFunction('ai-optimization', { action, log_id: btn.dataset.id });
      toast(t(action === 'apply' ? 'optimization.applied' : 'optimization.dismissed'), 'success');
      onChange?.();
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
      setLoading(btn, false);
    }
  }));
}
