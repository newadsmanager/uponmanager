// Unit tests for the budget / targeting guard rails.
// Run from supabase/functions:  deno test tests/
import { deepStrictEqual as assertEquals, ok as assert } from "node:assert";
import {
  applyOverrides, buildMetaTargeting, normalizeRecommendation, toMetaAmount, validateWizardInput,
  type RulesRow, type WizardInput,
} from "../_shared/campaign-rules.ts";

const rules: RulesRow = { currency: "USD", max_daily_budget_cents: 5000, max_lifetime_budget_cents: 50000, max_monthly_spend_cents: 100000 };
const input: WizardInput = { goal: "traffic", destination_url: "https://shop.example.com", country_codes: ["IQ"], max_daily_budget: 40, duration_days: 7 };
const ai = {
  status: "ok", clarification_questions: [], special_ad_category: "none", campaign_name: "Test", objective: "OUTCOME_AWARENESS",
  optimization_goal: "REACH", audience_strategy: "x", age_min: 16, age_max: 80, gender: "female", interest_keywords: ["Home decor"],
  placement_strategy: "instagram_only", daily_budget: 999, duration_days: 30, primary_text: "Hello", headline: "Buy",
  description: "", call_to_action: "SHOP_NOW", rationale: "r",
};

Deno.test("valid wizard input passes", () => assertEquals(validateWizardInput(input, rules), []));

Deno.test("wizard input errors are reported", () => {
  const e = validateWizardInput({ ...input, destination_url: "http://x.com", country_codes: ["ZZ"], max_daily_budget: 60, duration_days: 0, age_min: 40, age_max: 30 }, rules);
  for (const code of ["destination_url_invalid", "country_invalid", "budget_above_daily_cap", "duration_invalid", "age_invalid"]) assert(e.includes(code), code);
});

Deno.test("AI can never raise budget, duration, or change the objective", () => {
  const { config, errors } = normalizeRecommendation(ai, input, rules, { interests: [{ id: "1", name: "Home decor" }], city: null }, false);
  assertEquals(errors, []);
  assertEquals(config.objective, "OUTCOME_TRAFFIC");
  assertEquals(config.optimization_goal, "LINK_CLICKS");
  assertEquals(config.budget.daily_budget_cents, 4000);   // min(AI 999, user 40, cap 50)
  assertEquals(config.budget.duration_days, 7);           // min(AI 30, user 7)
  assertEquals(config.budget.lifetime_budget_cents, 28000);
  assertEquals([config.targeting.age_min, config.targeting.age_max], [18, 65]); // clamped
  assertEquals(config.targeting.genders, [2]);
  assertEquals(config.targeting.advantage_audience, 0);
});

Deno.test("lifetime above caps is rejected", () => {
  const { errors } = normalizeRecommendation({ ...ai, duration_days: 30 }, { ...input, duration_days: 30 }, rules, { interests: [], city: null }, false);
  assert(errors.includes("lifetime_above_cap"));
  assert(errors.includes("lifetime_above_monthly_cap"));
});

Deno.test("special ad categories are refused", () => {
  const { errors } = normalizeRecommendation({ ...ai, special_ad_category: "housing" }, input, rules, { interests: [], city: null }, false);
  assert(errors.includes("special_category_unsupported"));
});

Deno.test("unresolved city asks for clarification", () => {
  const { errors } = normalizeRecommendation(ai, { ...input, city: "Nowhere" }, rules, { interests: [], city: null }, false);
  assert(errors.includes("city_not_found"));
});

Deno.test("overrides are validated", () => {
  const { config } = normalizeRecommendation(ai, input, rules, { interests: [], city: null }, false);
  assertEquals(applyOverrides(config, { call_to_action: "HACK" }).errors, ["cta_invalid"]);
  assertEquals(applyOverrides(config, { headline: "" }).errors, ["copy_missing"]);
  assertEquals(applyOverrides(config, { headline: "New" }).config.creative.headline, "New");
});

Deno.test("targeting contains only validated values", () => {
  const { config } = normalizeRecommendation(ai, input, rules, { interests: [{ id: "6003", name: "Home decor" }], city: null }, false);
  const t = buildMetaTargeting(config) as Record<string, unknown>;
  assertEquals(t.geo_locations, { countries: ["IQ"] });
  assertEquals(t.targeting_automation, { advantage_audience: 0 });
  assertEquals(t.publisher_platforms, ["instagram"]);
  assertEquals(t.flexible_spec, [{ interests: [{ id: "6003", name: "Home decor" }] }]);
});

Deno.test("Meta currency offsets", () => {
  assertEquals(toMetaAmount(4000, "USD"), 4000);
  assertEquals(toMetaAmount(4000, "JPY"), 40);
});
