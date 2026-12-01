/**
 * campaigns.js — shared helpers for campaign pages: status badges, labels,
 * money/schedule formatting and server actions.
 */
import { callFunction } from './api.js';
import { escapeHtml, formatDate, formatMoney, t } from './ui.js';

export const STATUS_CLASS = {
  draft: '', validating: 'badge-info', ready: 'badge-info', publishing: 'badge-info', in_review: 'badge-warning',
  active: 'badge-success', paused: '', rejected: 'badge-danger', completed: '', error: 'badge-danger', deleted: '',
};

export function statusBadge(status) {
  return `<span class="badge ${STATUS_CLASS[status] ?? ''}">${escapeHtml(t(`campaign.status.${status}`))}</span>`;
}

export function simBadge(isSimulated) {
  return isSimulated ? `<span class="badge badge-sim">${escapeHtml(t('common.simulated'))}</span>` : '';
}

export function objectiveLabel(objective) {
  return t(`wizard.objectives.${objective}`);
}

export function money(cents, currency) {
  return `<span class="ltr">${escapeHtml(formatMoney(cents, currency))}</span>`;
}

export function scheduleText(start, end) {
  const opts = { dateStyle: 'medium' };
  return t('campaign.schedule', { start: formatDate(start, opts), end: formatDate(end, opts) });
}

export const campaignAction = (action, campaignId) => callFunction('meta-campaigns', { action, campaign_id: campaignId });
