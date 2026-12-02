// Campaign rules: what the AI may choose, JSON schemas for its output, and
// server-side validation against Meta requirements + the customer's limits.
// The AI never talks to Meta directly; only validated, normalized configs do.

import { arr, bool, enm, int, num, obj, str } from "./openai.ts";

// ---------------------------------------------------------------------------
// Supported options (deliberately narrow: each is fully implemented end-to-end)
// ---------------------------------------------------------------------------
export const OBJECTIVES = {
  OUTCOME_TRAFFIC: ["LINK_CLICKS"],
  OUTCOME_AWARENESS: ["REACH", "IMPRESSIONS"],
} as const;
export type Objective = keyof typeof OBJECTIVES;

export const CALL_TO_ACTIONS = [
  "LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "ORDER_NOW", "GET_OFFER", "SUBSCRIBE", "APPLY_NOW", "DOWNLOAD",
] as const;

export const SPECIAL_CATEGORIES = ["none", "housing", "employment", "financial", "politics"] as const;

export const LIMITS = {
  ageMin: 18,
  ageMax: 65,
  durationMin: 1,
  durationMax: 90,
  maxCountries: 5,
  maxInterests: 10,
  primaryTextMax: 2200,
  headlineMax: 255,
  descriptionMax: 255,
  nameMax: 200,
  defaultMinDailyMinor: 100, // fallback when Meta's min_daily_budget is unavailable (≈1.00 in most currencies)
};

/**
 * Meta budget fields use the currency's "offset": most currencies are in 1/100 units,
 * a few zero-decimal currencies in whole units. Internally we always store 1/100 units.
 * Verify against https://developers.facebook.com/docs/marketing-api/currencies before
 * enabling a new market.
 */
const ZERO_DECIMAL = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
export function toMetaAmount(cents: number, currency: string): number {
  return ZERO_DECIMAL.has(currency) ? Math.floor(cents / 100) : Math.floor(cents);
}
export function fromMetaAmount(amount: number, currency: string): number {
  return ZERO_DECIMAL.has(currency) ? amount * 100 : amount;
}

// ---------------------------------------------------------------------------
// AI output schemas (Structured Outputs, strict)
// ---------------------------------------------------------------------------
const scored = obj({ score: int("0 to 10"), assessment: str() });

export const ANALYSIS_SCHEMA = obj({
  summary: str("2-3 sentence overview of the creative"),
  main_subject: str(),
  products_or_services: arr(str()),
  promotional_message: str(),
  opening_hook: scored,
  visual_quality: scored,
  visual_appeal: scored,
  composition: scored,
  call_to_action: obj({ present: bool(), assessment: str() }),
  advertising_suitability: obj({
    score: int("0 to 100"),
    verdict: enm(["ready", "needs_improvement", "not_suitable"]),
    reasons: arr(str()),
  }),
  policy_risks: arr(str(), "Possible conflicts with Meta Advertising Standards; empty if none"),
  improvements: arr(str(), "Concrete, prioritized suggestions"),
  on_screen_text: str("Visible text in the creative, or empty string"),
  confidence: num("0 to 1"),
});

export const RECOMMENDATION_SCHEMA = obj({
  status: enm(["ok", "needs_clarification"]),
  clarification_questions: arr(str(), "Questions for the customer when status is needs_clarification"),
  special_ad_category: enm([...SPECIAL_CATEGORIES]),
  campaign_name: str(),
  objective: enm(Object.keys(OBJECTIVES)),
  optimization_goal: enm(["LINK_CLICKS", "REACH", "IMPRESSIONS"]),
  audience_strategy: str("Who to reach and why, 1-3 sentences"),
  age_min: int(),
  age_max: int(),
  gender: enm(["all", "male", "female"]),
  interest_keywords: arr(str(), "Up to 6 short English interest keywords to look up in Meta's targeting catalog"),
  placement_strategy: enm(["advantage_plus", "facebook_and_instagram", "facebook_only", "instagram_only"]),
  daily_budget: num("Average daily budget in major currency units; must not exceed the maximum given"),
  duration_days: int(),
  primary_text: str("Main ad text, ideally under 125 characters"),
  headline: str("Ideally under 40 characters"),
  description: str("Ideally under 30 characters"),
  call_to_action: enm([...CALL_TO_ACTIONS]),
  rationale: str("Why this configuration fits the business and creative"),
});

// deno-lint-ignore no-explicit-any
export type AiRecommendation = Record<string, any>;

// ---------------------------------------------------------------------------
// Normalized config stored in ai_campaign_recommendations.recommendation
// and campaigns.config — the only shape meta-campaigns accepts.
// ---------------------------------------------------------------------------
export interface CampaignConfig {
  name: string;
  objective: Objective;
  optimization_goal: string;
  special_ad_category: "none";
  targeting: {
    countries: string[];
    cities: { key: string; name: string; radius: number; distance_unit: "kilometer" }[];
    age_min: number;
    age_max: number;
    genders: number[]; // [] = all, [1] = male, [2] = female (Meta codes)
    interests: { id: string; name: string }[];
    advantage_audience: 0;
  };
  placements: { mode: "advantage_plus" | "manual"; publisher_platforms: string[] };
  budget: {
    currency: string;
    daily_budget_cents: number; // average pace
    duration_days: number;
    lifetime_budget_cents: number; // hard cap sent to Meta = max spend
  };
  creative: {
    primary_text: string;
    headline: string;
    description: string;
    call_to_action: string;
    destination_url: string;
  };
  audience_strategy: string;
  rationale: string;
  simulated: boolean;
}

export interface WizardInput {
  goal: "traffic" | "awareness";
  destination_url: string;
  country_codes: string[];
  city?: string;
  cities?: string[];
  age_min?: number | null;
  age_max?: number | null;
  max_daily_budget: number; // major units
  duration_days: number;
  notes?: string;
}

export interface RulesRow {
  currency: string;
  max_daily_budget_cents: number | null;
  max_lifetime_budget_cents: number | null;
  max_monthly_spend_cents: number | null;
}

const COUNTRY_RE = /^[A-Z]{2}$/;
let regionNames: Intl.DisplayNames | null = null;
// ISO 3166 user-assigned / private-use codes are never real targetable countries.
const PRIVATE_USE_RE = /^(AA|OO|Q[M-Z]|X[A-Z]|ZZ)$/;
export function isRealCountry(code: string): boolean {
  if (!COUNTRY_RE.test(code) || PRIVATE_USE_RE.test(code)) return false;
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    const name = regionNames.of(code);
    return Boolean(name) && name !== code;
  } catch {
    return true;
  }
}

export function isHttpsUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.hostname.includes(".");
  } catch {
    return false;
  }
}

/** Validates what the customer typed in the wizard. Returns error codes (translated in the UI). */
export function validateWizardInput(input: WizardInput, rules: RulesRow): string[] {
  const errors: string[] = [];
  if (!["traffic", "awareness"].includes(input.goal)) errors.push("goal_invalid");
  if (!isHttpsUrl(input.destination_url ?? "")) errors.push("destination_url_invalid");
  if (!Array.isArray(input.country_codes) || input.country_codes.length === 0) errors.push("countries_required");
  else if (input.country_codes.length > LIMITS.maxCountries) errors.push("too_many_countries");
  else if (!input.country_codes.every(isRealCountry)) errors.push("country_invalid");
  if (!Number.isInteger(input.duration_days) || input.duration_days < LIMITS.durationMin || input.duration_days > LIMITS.durationMax) {
    errors.push("duration_invalid");
  }
  if (!(input.max_daily_budget > 0)) errors.push("budget_invalid");
  const dailyCents = Math.round(input.max_daily_budget * 100);
  if (rules.max_daily_budget_cents && dailyCents > rules.max_daily_budget_cents) errors.push("budget_above_daily_cap");
  if (input.age_min != null && (input.age_min < LIMITS.ageMin || input.age_min > LIMITS.ageMax)) errors.push("age_invalid");
  if (input.age_max != null && (input.age_max < LIMITS.ageMin || input.age_max > LIMITS.ageMax)) errors.push("age_invalid");
  if (input.age_min != null && input.age_max != null && input.age_min > input.age_max) errors.push("age_invalid");
  if (input.city && input.city.length > 80) errors.push("city_invalid");
  if (Array.isArray(input.cities) && (input.cities.length > 10 || input.cities.some((city) => city.length > 80))) errors.push("city_invalid");
  if (input.notes && input.notes.length > 1000) errors.push("notes_too_long");
  return [...new Set(errors)];
}

/**
 * Turns the AI's suggestion into a safe config. Anything the AI got wrong is either
 * corrected toward the customer's limits (never above them) or reported as an error.
 */
export function normalizeRecommendation(
  ai: AiRecommendation,
  input: WizardInput,
  rules: RulesRow,
  resolved: { interests: { id: string; name: string }[]; cities: CampaignConfig["targeting"]["cities"] },
  simulated: boolean,
): { config: CampaignConfig; errors: string[]; questions: string[] } {
  const errors: string[] = [];
  const questions: string[] = Array.isArray(ai.clarification_questions) ? ai.clarification_questions.slice(0, 5) : [];

  if (ai.special_ad_category && ai.special_ad_category !== "none") errors.push("special_category_unsupported");

  // Objective must match the customer's goal.
  const objective: Objective = input.goal === "awareness" ? "OUTCOME_AWARENESS" : "OUTCOME_TRAFFIC";
  const goals = OBJECTIVES[objective] as readonly string[];
  const optimization_goal = goals.includes(ai.optimization_goal) ? ai.optimization_goal : goals[0];

  // Age: customer's explicit choice wins, then AI, clamped to legal range.
  const clampAge = (n: unknown, d: number) => Math.min(LIMITS.ageMax, Math.max(LIMITS.ageMin, Number.isInteger(n) ? n as number : d));
  let age_min = clampAge(input.age_min ?? ai.age_min, LIMITS.ageMin);
  let age_max = clampAge(input.age_max ?? ai.age_max, LIMITS.ageMax);
  if (age_min > age_max) [age_min, age_max] = [age_max, age_min];

  // Budget: never above the customer's maximum or their daily cap.
  const maxDailyCents = Math.min(
    Math.round(input.max_daily_budget * 100),
    rules.max_daily_budget_cents ?? Number.MAX_SAFE_INTEGER,
  );
  const aiDailyCents = Math.round((Number(ai.daily_budget) || 0) * 100);
  const daily_budget_cents = aiDailyCents > 0 ? Math.min(aiDailyCents, maxDailyCents) : maxDailyCents;
  const duration_days = Math.min(
    input.duration_days,
    Number.isInteger(ai.duration_days) && ai.duration_days >= LIMITS.durationMin ? ai.duration_days : input.duration_days,
  );
  const lifetime_budget_cents = daily_budget_cents * duration_days;
  if (rules.max_lifetime_budget_cents && lifetime_budget_cents > rules.max_lifetime_budget_cents) errors.push("lifetime_above_cap");
  if (rules.max_monthly_spend_cents && lifetime_budget_cents > rules.max_monthly_spend_cents) errors.push("lifetime_above_monthly_cap");

  const placementMode = "advantage_plus" as const;
  const platforms: string[] = [];

  const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
  const creative = {
    primary_text: text(ai.primary_text, LIMITS.primaryTextMax),
    headline: text(ai.headline, LIMITS.headlineMax),
    description: text(ai.description, LIMITS.descriptionMax),
    call_to_action: (CALL_TO_ACTIONS as readonly string[]).includes(ai.call_to_action) ? ai.call_to_action : "LEARN_MORE",
    destination_url: input.destination_url,
  };
  if (!creative.primary_text || !creative.headline) errors.push("copy_missing");

  const selectedCities = [...(input.cities ?? []), ...(input.city ? [input.city] : [])].filter((value, index, all) => all.indexOf(value) === index);
  if (selectedCities.length && resolved.cities.length !== selectedCities.length) {
    errors.push("city_not_found");
  }

  const config: CampaignConfig = {
    name: text(ai.campaign_name, LIMITS.nameMax) || "AI campaign",
    objective,
    optimization_goal,
    special_ad_category: "none",
    targeting: {
      countries: resolved.cities.length ? [] : input.country_codes,
      cities: resolved.cities,
      age_min,
      age_max,
      genders: ai.gender === "male" ? [1] : ai.gender === "female" ? [2] : [],
      interests: resolved.interests.slice(0, LIMITS.maxInterests),
      advantage_audience: 0, // explicit (required since v26 for constrained targeting); respects the customer's limits
    },
    placements: { mode: placementMode, publisher_platforms: placementMode === "manual" ? platforms : [] },
    budget: { currency: rules.currency, daily_budget_cents, duration_days, lifetime_budget_cents },
    creative,
    audience_strategy: text(ai.audience_strategy, 1000),
    rationale: text(ai.rationale, 2000),
    simulated,
  };
  return { config, errors: [...new Set(errors)], questions };
}

/** Applies customer edits from the review step and re-validates. */
export function applyOverrides(config: CampaignConfig, o: Record<string, unknown> | undefined): { config: CampaignConfig; errors: string[] } {
  const errors: string[] = [];
  const c: CampaignConfig = structuredClone(config);
  if (o && typeof o === "object") {
    const s = (k: string, max: number) => (typeof o[k] === "string" ? String(o[k]).trim().slice(0, max) : undefined);
    c.name = s("name", LIMITS.nameMax) ?? c.name;
    c.creative.primary_text = s("primary_text", LIMITS.primaryTextMax) ?? c.creative.primary_text;
    c.creative.headline = s("headline", LIMITS.headlineMax) ?? c.creative.headline;
    c.creative.description = s("description", LIMITS.descriptionMax) ?? c.creative.description;
    if (typeof o.call_to_action === "string") {
      if ((CALL_TO_ACTIONS as readonly string[]).includes(o.call_to_action)) c.creative.call_to_action = o.call_to_action;
      else errors.push("cta_invalid");
    }
  }
  if (!c.name) errors.push("name_missing");
  if (!c.creative.primary_text || !c.creative.headline) errors.push("copy_missing");
  return { config: c, errors };
}

/** Meta ad set "targeting" object built only from validated values. */
export function buildMetaTargeting(cfg: CampaignConfig): Record<string, unknown> {
  const t = cfg.targeting;
  const targeting: Record<string, unknown> = {
    geo_locations: t.cities.length
      ? { cities: t.cities.map((c) => ({ key: c.key, radius: c.radius, distance_unit: c.distance_unit })) }
      : { countries: t.countries },
    age_min: t.age_min,
    age_max: t.age_max,
    targeting_automation: { advantage_audience: t.advantage_audience },
  };
  if (t.genders.length) targeting.genders = t.genders;
  if (t.interests.length) targeting.flexible_spec = [{ interests: t.interests }];
  if (cfg.placements.mode === "manual") {
    targeting.publisher_platforms = cfg.placements.publisher_platforms;
    if (cfg.placements.publisher_platforms.includes("facebook")) {
      targeting.facebook_positions = ["feed", "video_feeds", "story", "facebook_reels"];
    }
    if (cfg.placements.publisher_platforms.includes("instagram")) {
      targeting.instagram_positions = ["stream", "story", "reels", "explore"];
    }
  }
  return targeting;
}
