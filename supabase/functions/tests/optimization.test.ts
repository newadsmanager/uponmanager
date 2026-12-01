// Unit tests for optimization guard rails.  Run: deno test tests/
import { deepStrictEqual as eq, ok } from "node:assert";
import {
  boundDecision, type CampaignFacts, computeMetrics, gate, heuristicSuggestion, type OptRules, type PerfRow, ruleBasedPause,
} from "../_shared/optimization-rules.ts";

const now = new Date("2026-12-05T12:00:00Z");
const camp: CampaignFacts = {
  objective: "OUTCOME_TRAFFIC", lifetime_budget_cents: 28000,
  start_time: "2026-12-01T00:00:00Z", end_time: "2026-12-08T00:00:00Z",
  published_at: "2026-12-01T00:00:00Z", last_optimized_at: null,
};
const rules: OptRules = {
  max_daily_budget_cents: 5000, max_lifetime_budget_cents: 32000, max_monthly_spend_cents: 100000,
  max_budget_increase_pct: 20, min_impressions_before_change: 1000, min_days_before_change: 3,
  min_hours_between_changes: 24, pause_if_ctr_below_pct: null, pause_if_cost_per_result_above_cents: null,
};
const rows: PerfRow[] = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => ({
  date_start: d, impressions: 2000, reach: 1500, clicks: 40, spend: 38, leads: 0, conversions: 0,
}));
const m = computeMetrics(rows, "OUTCOME_TRAFFIC", camp, now);
const ctx = { committedOthersCents: 0, durationDays: 7, minDailyCents: 100 };

Deno.test("metrics", () => {
  eq([m.impressions, m.clicks, m.spend_cents, m.results, m.days_with_data], [8000, 160, 15200, 160, 4]);
  eq(m.ctr_pct, 2);
  eq(m.cost_per_result_cents, 95);
});

Deno.test("gates", () => {
  eq(gate(m, rules, camp, { usedThisMonth: 0, monthlyLimit: 20 }, now), null);
  eq(gate(m, { ...rules, min_impressions_before_change: 9000 }, camp, { usedThisMonth: 0, monthlyLimit: 20 }, now), "not_enough_impressions");
  eq(gate(m, { ...rules, min_days_before_change: 5 }, camp, { usedThisMonth: 0, monthlyLimit: 20 }, now), "not_enough_days");
  eq(gate(m, rules, { ...camp, last_optimized_at: "2026-12-05T02:00:00Z" }, { usedThisMonth: 0, monthlyLimit: 20 }, now), "cooldown");
  eq(gate(m, rules, camp, { usedThisMonth: 20, monthlyLimit: 20 }, now), "plan_limit_optimizations");
});

Deno.test("increase is limited by max % and by every cap", () => {
  const d = boundDecision({ action: "increase_budget", pct: 80 }, m, rules, camp, ctx);
  // 20% max → 33600, but lifetime cap 32000 wins
  eq([d.action, d.new_lifetime_budget_cents], ["increase_budget", 32000]);
  const tightMonthly = boundDecision({ action: "increase_budget", pct: 20 }, m, { ...rules, max_lifetime_budget_cents: null }, camp, { ...ctx, committedOthersCents: 70000 });
  eq(tightMonthly.new_lifetime_budget_cents, 30000); // 100000 - 70000
  const noRoom = boundDecision({ action: "increase_budget", pct: 20 }, m, rules, camp, { ...ctx, committedOthersCents: 72000 });
  eq([noRoom.action, noRoom.reason], ["keep", "caps_reached"]);
});

Deno.test("decrease never goes below money already spent", () => {
  const d = boundDecision({ action: "decrease_budget", pct: 90 }, m, rules, camp, ctx);
  ok(d.new_lifetime_budget_cents! >= m.spend_cents);
  ok(d.pct <= 50);
});

Deno.test("customer pause thresholds", () => {
  eq(ruleBasedPause(m, { ...rules, pause_if_ctr_below_pct: 3 })?.reason, "rule_ctr_below");
  eq(ruleBasedPause(m, { ...rules, pause_if_cost_per_result_above_cents: 50 })?.reason, "rule_cpr_above");
  eq(ruleBasedPause(m, rules), null);
});

Deno.test("simulation heuristic", () => {
  eq(heuristicSuggestion(m, "OUTCOME_TRAFFIC").action, "increase_budget");
});
