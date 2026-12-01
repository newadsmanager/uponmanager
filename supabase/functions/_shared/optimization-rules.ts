// Optimization guard rails (pure functions — unit tested in tests/optimization.test.ts).
// The AI may only *suggest*; these functions decide what is allowed and by how much.

import { enm, int, obj, str } from "./openai.ts";

export interface PerfRow {
  date_start: string;
  impressions: number;
  reach: number;
  clicks: number;
  spend: number; // major units
  leads: number;
  conversions: number;
}

export interface Metrics {
  days_with_data: number;
  impressions: number;
  reach: number;
  clicks: number;
  results: number;
  spend_cents: number;
  ctr_pct: number;
  cpc_cents: number | null;
  cpm_cents: number | null;
  cost_per_result_cents: number | null;
  recent: { impressions: number; clicks: number; spend_cents: number; results: number; ctr_pct: number };
  spent_share: number; // spent / lifetime budget
  time_share: number; // elapsed / total duration
}

export interface OptRules {
  max_daily_budget_cents: number | null;
  max_lifetime_budget_cents: number | null;
  max_monthly_spend_cents: number | null;
  max_budget_increase_pct: number;
  min_impressions_before_change: number;
  min_days_before_change: number;
  min_hours_between_changes: number;
  pause_if_ctr_below_pct: number | null;
  pause_if_cost_per_result_above_cents: number | null;
}

export interface CampaignFacts {
  objective: string;
  lifetime_budget_cents: number;
  start_time: string;
  end_time: string;
  published_at: string | null;
  last_optimized_at: string | null;
}

export type Action = "keep" | "increase_budget" | "decrease_budget" | "pause";

export interface Decision {
  action: Action;
  pct: number;
  new_lifetime_budget_cents: number | null;
  reason: string; // machine code, translated in the UI
  source: "rule" | "ai" | "guard";
  rationale?: string;
}

const round = (n: number) => Math.round(n);

/** Results = link clicks for traffic, reach for awareness. */
export function computeMetrics(rows: PerfRow[], objective: string, c: CampaignFacts, now = new Date()): Metrics {
  const sum = (k: keyof PerfRow, list = rows) => list.reduce((a, r) => a + Number(r[k] || 0), 0);
  const resultsOf = (list: PerfRow[]) => objective === "OUTCOME_AWARENESS" ? sum("reach", list) : sum("clicks", list);
  const sorted = [...rows].sort((a, b) => a.date_start.localeCompare(b.date_start));
  const recentRows = sorted.slice(-3);

  const impressions = sum("impressions");
  const clicks = sum("clicks");
  const spend_cents = round(sum("spend") * 100);
  const results = resultsOf(rows);
  const rImpr = sum("impressions", recentRows);
  const rClicks = sum("clicks", recentRows);

  const start = new Date(c.published_at ?? c.start_time).getTime();
  const end = new Date(c.end_time).getTime();
  const time_share = Math.min(1, Math.max(0, (now.getTime() - start) / Math.max(1, end - start)));

  return {
    days_with_data: new Set(rows.filter((r) => r.impressions > 0).map((r) => r.date_start)).size,
    impressions,
    reach: sum("reach"),
    clicks,
    results,
    spend_cents,
    ctr_pct: impressions ? (clicks / impressions) * 100 : 0,
    cpc_cents: clicks ? round(spend_cents / clicks) : null,
    cpm_cents: impressions ? round((spend_cents / impressions) * 1000) : null,
    cost_per_result_cents: results ? round(spend_cents / results) : null,
    recent: {
      impressions: rImpr,
      clicks: rClicks,
      spend_cents: round(sum("spend", recentRows) * 100),
      results: resultsOf(recentRows),
      ctr_pct: rImpr ? (rClicks / rImpr) * 100 : 0,
    },
    spent_share: c.lifetime_budget_cents ? spend_cents / c.lifetime_budget_cents : 0,
    time_share,
  };
}

/** Returns a reason code when the campaign must not be changed now, else null. */
export function gate(m: Metrics, r: OptRules, c: CampaignFacts, opts: { usedThisMonth: number; monthlyLimit: number }, now = new Date()): string | null {
  if (opts.monthlyLimit && opts.usedThisMonth >= opts.monthlyLimit) return "plan_limit_optimizations";
  if (new Date(c.end_time) <= now) return "campaign_ended";
  if (m.days_with_data < r.min_days_before_change) return "not_enough_days";
  if (m.impressions < r.min_impressions_before_change) return "not_enough_impressions";
  if (c.last_optimized_at) {
    const hours = (now.getTime() - new Date(c.last_optimized_at).getTime()) / 3_600_000;
    if (hours < r.min_hours_between_changes) return "cooldown";
  }
  return null;
}

/** Customer-defined pause thresholds win over any AI suggestion. */
export function ruleBasedPause(m: Metrics, r: OptRules): Decision | null {
  if (r.pause_if_ctr_below_pct != null && m.ctr_pct < Number(r.pause_if_ctr_below_pct)) {
    return { action: "pause", pct: 0, new_lifetime_budget_cents: null, reason: "rule_ctr_below", source: "rule" };
  }
  if (r.pause_if_cost_per_result_above_cents != null && m.cost_per_result_cents != null
    && m.cost_per_result_cents > r.pause_if_cost_per_result_above_cents) {
    return { action: "pause", pct: 0, new_lifetime_budget_cents: null, reason: "rule_cpr_above", source: "rule" };
  }
  return null;
}

/**
 * Converts an AI suggestion into an allowed change. Budget increases are limited by
 * max_budget_increase_pct, the lifetime cap, the daily cap (average pace) and the monthly
 * cap including other running campaigns. Decreases never go below what is already spent.
 */
export function boundDecision(
  suggestion: { action: Action; pct: number; rationale?: string },
  m: Metrics,
  r: OptRules,
  c: CampaignFacts,
  ctx: { committedOthersCents: number; durationDays: number; minDailyCents: number },
): Decision {
  const lifetime = c.lifetime_budget_cents;
  const base = { rationale: suggestion.rationale, source: "ai" as const };

  if (suggestion.action === "pause") return { ...base, action: "pause", pct: 0, new_lifetime_budget_cents: null, reason: "ai_pause" };

  if (suggestion.action === "increase_budget") {
    const pct = Math.max(0, Math.min(Number(suggestion.pct) || 0, r.max_budget_increase_pct));
    let target = round(lifetime * (1 + pct / 100));
    const limits = [
      r.max_lifetime_budget_cents,
      r.max_daily_budget_cents ? r.max_daily_budget_cents * ctx.durationDays : null,
      r.max_monthly_spend_cents ? r.max_monthly_spend_cents - ctx.committedOthersCents : null,
    ].filter((v): v is number => v != null);
    for (const l of limits) target = Math.min(target, l);
    if (target <= lifetime || (target - lifetime) / lifetime < 0.01) {
      return { ...base, action: "keep", pct: 0, new_lifetime_budget_cents: null, reason: pct > 0 ? "caps_reached" : "no_change" };
    }
    return { ...base, action: "increase_budget", pct: round(((target - lifetime) / lifetime) * 100), new_lifetime_budget_cents: target, reason: "ai_increase" };
  }

  if (suggestion.action === "decrease_budget") {
    const pct = Math.max(0, Math.min(Number(suggestion.pct) || 0, 50));
    const remainingDays = Math.max(1, Math.ceil(ctx.durationDays * (1 - m.time_share)));
    const floor = round(m.spend_cents * 1.1 + ctx.minDailyCents * remainingDays);
    const target = Math.max(round(lifetime * (1 - pct / 100)), floor);
    if (target >= lifetime) return { ...base, action: "keep", pct: 0, new_lifetime_budget_cents: null, reason: "no_change" };
    return { ...base, action: "decrease_budget", pct: round(((lifetime - target) / lifetime) * 100), new_lifetime_budget_cents: target, reason: "ai_decrease" };
  }

  return { ...base, action: "keep", pct: 0, new_lifetime_budget_cents: null, reason: "no_change" };
}

/** Deterministic stand-in for the AI in simulation mode (and a sanity reference). */
export function heuristicSuggestion(m: Metrics, objective: string): { action: Action; pct: number; rationale: string } {
  if (objective === "OUTCOME_TRAFFIC") {
    if (m.ctr_pct >= 1.5 && m.spent_share >= m.time_share * 0.8) return { action: "increase_budget", pct: 15, rationale: "Simulated: strong click-through rate and the budget is pacing fully." };
    if (m.ctr_pct < 0.6) return { action: "decrease_budget", pct: 20, rationale: "Simulated: click-through rate is well below typical levels." };
  } else {
    if (m.cpm_cents != null && m.cpm_cents < 300 && m.spent_share >= m.time_share * 0.8) return { action: "increase_budget", pct: 10, rationale: "Simulated: low cost per 1,000 impressions." };
  }
  return { action: "keep", pct: 0, rationale: "Simulated: performance is within normal ranges; no change." };
}

export const OPTIMIZATION_SCHEMA = obj({
  action: enm(["keep", "increase_budget", "decrease_budget", "pause"]),
  pct: int("Percentage change for budget actions, 0 for keep/pause"),
  rationale: str("Short explanation in the requested language, citing the metrics used"),
});
