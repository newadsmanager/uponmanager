/**
 * performance.js — loads daily campaign_performance rows and turns them into
 * totals, KPI tiles and chart series. Reach is summed per day, so it can count
 * the same person on different days (labelled "daily reach" in the UI).
 */
import { supabase } from './supabase.js';
import { escapeHtml, formatMoney, formatNumber, t } from './ui.js';
import { getLang, locale } from './i18n.js';

export const ymd = (d) => d.toISOString().slice(0, 10);

export function rangeDays(days) {
  const to = new Date();
  const from = new Date(to.getTime() - (days - 1) * 86_400_000);
  return { from: ymd(from), to: ymd(to) };
}

export async function loadDaily(businessId, { from, to, campaignId }) {
  let q = supabase.from('campaign_performance')
    .select('campaign_id, date_start, impressions, reach, clicks, spend, leads, conversions, roas, is_simulated')
    .eq('business_id', businessId).eq('level', 'campaign')
    .gte('date_start', from).lte('date_start', to).order('date_start').limit(5000);
  if (campaignId) q = q.eq('campaign_id', campaignId);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

/** objectives: Map(campaign_id → objective) so "results" follows each campaign's goal. */
export function totals(rows, objectives = new Map()) {
  const s = { spend: 0, impressions: 0, reach: 0, clicks: 0, results: 0, leads: 0, conversions: 0, simulated: false };
  const kinds = new Set();
  for (const r of rows) {
    s.spend += Number(r.spend) || 0;
    s.impressions += r.impressions || 0;
    s.reach += r.reach || 0;
    s.clicks += r.clicks || 0;
    s.leads += r.leads || 0;
    s.conversions += r.conversions || 0;
    const awareness = objectives.get(r.campaign_id) === 'OUTCOME_AWARENESS';
    kinds.add(awareness ? 'awareness' : 'traffic');
    s.results += awareness ? (r.reach || 0) : (r.clicks || 0);
    if (r.is_simulated) s.simulated = true;
  }
  const cents = Math.round(s.spend * 100);
  const mixed = kinds.size > 1;
  const per1000 = !mixed && kinds.has('awareness');
  return {
    mixed,
    per1000,
    ...s,
    spend_cents: cents,
    ctr: s.impressions ? (s.clicks / s.impressions) * 100 : null,
    cpc_cents: s.clicks ? Math.round(cents / s.clicks) : null,
    cpm_cents: s.impressions ? Math.round((cents / s.impressions) * 1000) : null,
    // Awareness "results" are people reached → cost per 1,000 reached; mixed goals can't be blended.
    cpr_cents: mixed || !s.results ? null : Math.round((cents / s.results) * (per1000 ? 1000 : 1)),
  };
}

/** One value per day in [from, to], zero-filled. */
export function dailySeries(rows, from, to, pick) {
  const byDay = new Map();
  for (const r of rows) byDay.set(r.date_start, (byDay.get(r.date_start) || 0) + pick(r));
  const out = [];
  for (let d = new Date(`${from}T00:00:00Z`); ymd(d) <= to; d = new Date(d.getTime() + 86_400_000)) {
    out.push({ x: ymd(d), y: byDay.get(ymd(d)) || 0 });
  }
  return out;
}

export const formatDay = (iso) => new Intl.DateTimeFormat(locale(),
  getLang() === 'ar' ? { month: 'numeric', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' },
).format(new Date(`${iso}T00:00:00Z`)).replace(/[\u200e\u200f\u061c]/g, ''); // drop bidi marks inside LTR charts
export const pct = (v) => (v == null ? '—' : `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 }).format(v)}%`);
export const moneyText = (cents, currency) => (cents == null ? '—' : formatMoney(cents, currency));

function tile(label, value, meta) {
  return `<div class="stat"><div class="stat-label">${escapeHtml(label)}</div>
    <div class="stat-value ltr">${escapeHtml(value)}</div>${meta ? `<div class="stat-meta">${escapeHtml(meta)}</div>` : ''}</div>`;
}

export function kpiTiles(tot, currency, { compact = false } = {}) {
  const list = [
    tile(t('analytics.spend'), moneyText(tot.spend_cents, currency)),
    tile(t('analytics.impressions'), formatNumber(tot.impressions)),
    tile(t('analytics.clicks'), formatNumber(tot.clicks)),
    tile(t('analytics.ctr'), pct(tot.ctr)),
  ];
  if (!compact) {
    list.push(
      tile(t('analytics.reach'), formatNumber(tot.reach), t('analytics.reachNote')),
      tile(t('analytics.cpc'), moneyText(tot.cpc_cents, currency)),
      tile(t('analytics.cpm'), moneyText(tot.cpm_cents, currency)),
      tile(t(tot.per1000 ? 'analytics.cpr1000' : 'analytics.cpr'), moneyText(tot.cpr_cents, currency),
        t(tot.mixed ? 'analytics.cprMixed' : tot.per1000 ? 'analytics.cpr1000Note' : 'analytics.cprNote')),
    );
  }
  return list.join('');
}
