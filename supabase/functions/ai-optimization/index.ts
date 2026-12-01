// ai-optimization — reviews running campaigns and adjusts them inside the customer's rules.
//
//   POST { action: "run", campaign_id }   (auth)  → evaluate one campaign now
//   POST { action: "apply", log_id }      (auth)  → approve a proposed change
//   POST { action: "dismiss", log_id }    (auth)  → reject a proposed change
//   POST { action: "cron" } + x-cron-secret       → evaluate every active campaign
//
// Autonomous optimization ON  → allowed changes are executed and logged ("executed").
// Autonomous optimization OFF → changes are stored as proposals ("proposed") for approval.
// Every decision is bounded by optimization-rules.ts and written to optimization_logs.

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, notify, rateLimit, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { isCronRequest, runPool } from "../_shared/cron.ts";
import { metaForBusiness, type MetaContext } from "../_shared/meta-connection.ts";
import type { CampaignRow } from "../_shared/campaign-status.ts";
import { aiConfig, structuredCompletion } from "../_shared/openai.ts";
import { type CampaignConfig, toMetaAmount } from "../_shared/campaign-rules.ts";
import {
  type Action, boundDecision, type CampaignFacts, computeMetrics, type Decision, gate, heuristicSuggestion,
  type Metrics, OPTIMIZATION_SCHEMA, type OptRules, type PerfRow, ruleBasedPause,
} from "../_shared/optimization-rules.ts";

const SELECT = "*, ad_accounts(connection_id)";
const ACTION_LABEL: Record<string, { en: string; ar: string }> = {
  increase_budget: { en: "Budget increased", ar: "تمت زيادة الميزانية" },
  decrease_budget: { en: "Budget decreased", ar: "تم تخفيض الميزانية" },
  pause: { en: "Campaign paused", ar: "تم إيقاف الحملة مؤقتًا" },
};

serve("ai-optimization", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  if (isCronRequest(req)) return json(req, await runCron());

  const { user } = await requireUser(req);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 20 });
  const business = await requireBusiness(user.id, body.business_id, action === "run" ? "editor" : "admin");
  await rateLimit(`optimize:${user.id}`, 10, 600);

  if (action === "run") {
    const c = await loadCampaign(business.id, body.campaign_id);
    const log = await evaluate(c, { manual: true, userId: user.id });
    return json(req, { log });
  }
  if (action === "apply" || action === "dismiss") {
    return json(req, { log: await decide(req, user.id, business.id, body.log_id, action) });
  }
  throw new HttpError(400, "Unknown action", "validation_error");
});

// ---------------------------------------------------------------------------
async function loadCampaign(businessId: string, id: unknown): Promise<CampaignRow> {
  if (typeof id !== "string" || !UUID_RE.test(id)) throw new HttpError(400, "Invalid campaign_id", "validation_error");
  const { data, error } = await adminClient().from("campaigns").select(SELECT).eq("id", id).eq("business_id", businessId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Campaign not found", "not_found");
  return data;
}

async function loadContext(c: CampaignRow) {
  const db = adminClient();
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
  const [{ data: rules }, { data: limits }, { count: used }, { data: rows }, { data: committed }, { data: profile }] = await Promise.all([
    db.from("optimization_rules").select("*").eq("business_id", c.business_id).single(),
    db.rpc("get_plan_limits", { p_business_id: c.business_id }),
    db.from("optimization_logs").select("id", { count: "exact", head: true })
      .eq("business_id", c.business_id).in("state", ["executed", "applied"]).gte("created_at", monthStart),
    db.from("campaign_performance").select("date_start, impressions, reach, clicks, spend, leads, conversions")
      .eq("campaign_id", c.id).eq("level", "campaign"),
    db.rpc("get_committed_spend", { p_business_id: c.business_id, p_exclude_campaign: c.id }),
    c.created_by ? db.from("profiles").select("locale").eq("id", c.created_by).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const facts: CampaignFacts = {
    objective: c.objective,
    lifetime_budget_cents: Number(c.lifetime_budget_cents ?? c.max_spend_cents),
    start_time: c.start_time,
    end_time: c.end_time,
    published_at: c.published_at,
    last_optimized_at: c.last_optimized_at,
  };
  const metrics = computeMetrics((rows ?? []) as PerfRow[], c.objective, facts);
  const durationDays = Math.max(1, Math.round((new Date(c.end_time).getTime() - new Date(c.start_time).getTime()) / 86_400_000));
  return {
    rules: rules as OptRules & { autonomous_optimization_enabled: boolean; currency: string },
    monthlyLimit: Number(limits?.optimizations ?? 0),
    used: used ?? 0,
    facts,
    metrics,
    committedOthers: Number(committed ?? 0),
    durationDays,
    locale: (profile as { locale?: string } | null)?.locale === "ar" ? "ar" : "en",
  };
}

async function suggest(c: CampaignRow, m: Metrics, r: OptRules, locale: string, durationDays: number) {
  const cfg = aiConfig();
  if (cfg.simulated) return { ...heuristicSuggestion(m, c.objective), model: "simulation" };
  const out = await structuredCompletion<{ action: Action; pct: number; rationale: string }>({
    schemaName: "optimization_decision",
    schema: OPTIMIZATION_SCHEMA,
    system: [
      "You are a cautious performance marketer reviewing one Meta ad campaign.",
      "Choose ONE action: keep, increase_budget, decrease_budget or pause.",
      `Budget increases are capped at ${r.max_budget_increase_pct}% and decreases at 50%. Prefer 'keep' when data is noisy or results are mixed.`,
      "Increase only when results are strong AND the budget is being fully spent. Decrease or pause when cost per result is clearly poor versus the campaign's own trend.",
      "Results: link clicks for OUTCOME_TRAFFIC, reach for OUTCOME_AWARENESS. Amounts are in minor currency units (cents).",
      "Never promise outcomes. Cite the numbers you used.",
      `Write the rationale in ${locale === "ar" ? "Modern Standard Arabic" : "English"}.`,
    ].join("\n"),
    userText: JSON.stringify({
      objective: c.objective,
      currency: c.currency,
      lifetime_budget_cents: c.lifetime_budget_cents,
      duration_days: durationDays,
      metrics: m,
    }),
    maxOutputTokens: 800,
  });
  return { ...out.data, model: out.model };
}

// ---------------------------------------------------------------------------
// Evaluate one campaign
// ---------------------------------------------------------------------------
async function evaluate(c: CampaignRow, opts: { manual: boolean; userId?: string }) {
  const db = adminClient();
  if (c.status !== "active") {
    if (!opts.manual) return null;
    throw new HttpError(409, "Only active campaigns can be optimized", "invalid_state");
  }
  const ctx = await loadContext(c);
  const { data: sub } = await db.from("subscriptions").select("status, trial_ends_at, current_period_end").eq("business_id", c.business_id).maybeSingle();
  const subActive = sub && ((sub.status === "trialing" && (!sub.trial_ends_at || new Date(sub.trial_ends_at) > new Date()))
    || (sub.status === "active" && (!sub.current_period_end || new Date(sub.current_period_end) > new Date())) || sub.status === "past_due");
  const base = {
    business_id: c.business_id,
    campaign_id: c.id,
    entity_type: "adset",
    entity_meta_id: c.build_state?.adset_id ?? null,
    is_simulated: c.is_simulated,
    metrics: ctx.metrics,
    before_state: { lifetime_budget_cents: ctx.facts.lifetime_budget_cents, status: c.status },
  };

  const blocked = subActive ? gate(ctx.metrics, ctx.rules, ctx.facts, { usedThisMonth: ctx.used, monthlyLimit: ctx.monthlyLimit }) : "subscription_inactive";
  if (blocked) {
    if (!opts.manual) return null;
    return await insertLog({ ...base, action: "skipped", state: "skipped", reason: blocked, executed: false });
  }

  let decision: Decision | null = ruleBasedPause(ctx.metrics, ctx.rules);
  if (!decision) {
    const s = await suggest(c, ctx.metrics, ctx.rules, ctx.locale, ctx.durationDays);
    decision = boundDecision(s, ctx.metrics, ctx.rules, ctx.facts, {
      committedOthersCents: ctx.committedOthers, durationDays: ctx.durationDays, minDailyCents: 100,
    });
  }

  if (decision.action === "keep") {
    if (!opts.manual) return null;
    return await insertLog({ ...base, action: "recommendation_only", state: "skipped", reason: decision.reason, ai_rationale: decision.rationale ?? null, executed: false });
  }

  // Avoid duplicate proposals for the same campaign.
  const { data: pending } = await db.from("optimization_logs").select("id")
    .eq("campaign_id", c.id).eq("state", "proposed").gte("created_at", new Date(Date.now() - 86_400_000).toISOString()).limit(1);
  if (!ctx.rules.autonomous_optimization_enabled && pending?.length) return null;

  const proposed_change = { action: decision.action, pct: decision.pct, new_lifetime_budget_cents: decision.new_lifetime_budget_cents };
  const entity_type = decision.action === "pause" ? "campaign" : "adset";
  const entity_meta_id = decision.action === "pause" ? c.build_state?.campaign_id : c.build_state?.adset_id;

  if (!ctx.rules.autonomous_optimization_enabled) {
    const log = await insertLog({
      ...base, entity_type, entity_meta_id, action: decision.action, state: "proposed", reason: decision.reason,
      ai_rationale: decision.rationale ?? null, executed: false, proposed_change,
    });
    if (c.created_by) {
      await notify(c.created_by, c.business_id, {
        type: "info",
        title: { en: "AI suggests a change", ar: "يقترح الذكاء الاصطناعي تغييرًا" },
        body: { en: `"${c.name}": ${ACTION_LABEL[decision.action].en.toLowerCase()} — review it in Analytics.`, ar: `«${c.name}»: ${ACTION_LABEL[decision.action].ar} — راجعه في التحليلات.` },
        link: "/dashboard/analytics.html#optimizations",
      });
    }
    return log;
  }

  return await execute(c, decision, { ...base, entity_type, entity_meta_id, proposed_change }, "executed", opts.userId);
}

async function insertLog(row: Record<string, unknown>) {
  const { data, error } = await adminClient().from("optimization_logs").insert(row).select("*").single();
  if (error) throw error;
  return data;
}

async function execute(
  c: CampaignRow, decision: Decision, base: Record<string, unknown>, state: "executed" | "applied", userId?: string, existingLogId?: string,
) {
  const db = adminClient();
  const meta: MetaContext = await metaForBusiness(c.business_id, c.ad_accounts?.connection_id);
  const now = new Date().toISOString();
  let after: Record<string, unknown> = {};
  try {
    if (decision.action === "pause") {
      await meta.client.post(c.build_state.campaign_id, { status: "PAUSED" });
      await db.from("campaigns").update({ status: "paused", last_optimized_at: now }).eq("id", c.id);
      after = { status: "paused" };
    } else {
      const cents = decision.new_lifetime_budget_cents!;
      await meta.client.post(c.build_state.adset_id, { lifetime_budget: toMetaAmount(cents, c.currency) });
      const cfg = (c.config ?? {}) as CampaignConfig;
      if (cfg.budget) {
        cfg.budget.lifetime_budget_cents = cents;
        cfg.budget.daily_budget_cents = Math.round(cents / Math.max(1, cfg.budget.duration_days));
      }
      await db.from("campaigns").update({ lifetime_budget_cents: cents, max_spend_cents: cents, config: cfg, last_optimized_at: now }).eq("id", c.id);
      await db.from("ad_sets").update({ lifetime_budget_cents: cents }).eq("campaign_id", c.id);
      after = { lifetime_budget_cents: cents };
    }
  } catch (err) {
    const fail = { state: "failed", executed: false, error_message: (err as Error).message?.slice(0, 500) };
    if (existingLogId) await db.from("optimization_logs").update(fail).eq("id", existingLogId);
    else await insertLog({ ...base, action: decision.action, reason: decision.reason, ai_rationale: decision.rationale ?? null, ...fail });
    throw err;
  }

  const fields = { state, executed: true, after_state: after, decided_by: userId ?? null, decided_at: state === "applied" ? now : null };
  let log;
  if (existingLogId) {
    const { data } = await db.from("optimization_logs").update(fields).eq("id", existingLogId).select("*").single();
    log = data;
  } else {
    log = await insertLog({ ...base, action: decision.action, reason: decision.reason, ai_rationale: decision.rationale ?? null, ...fields });
  }
  await audit({
    actorId: userId ?? null, actorType: state === "executed" ? "ai" : "user", businessId: c.business_id,
    action: `optimization.${decision.action}`, entityType: "campaign", entityId: c.id,
    metadata: { before: base.before_state, after, reason: decision.reason, simulated: c.is_simulated },
  });
  if (c.created_by && state === "executed") {
    await notify(c.created_by, c.business_id, {
      type: "info",
      title: ACTION_LABEL[decision.action],
      body: { en: `AI optimization on "${c.name}". See the log in Analytics.`, ar: `تحسين تلقائي على «${c.name}». راجع السجل في التحليلات.` },
      link: "/dashboard/analytics.html#optimizations",
    });
  }
  return log;
}

// ---------------------------------------------------------------------------
// Customer decision on a proposal (re-validated against today's numbers and caps)
// ---------------------------------------------------------------------------
async function decide(req: Request, userId: string, businessId: string, logId: unknown, action: "apply" | "dismiss") {
  if (typeof logId !== "string" || !UUID_RE.test(logId)) throw new HttpError(400, "Invalid log_id", "validation_error");
  const db = adminClient();
  const { data: log } = await db.from("optimization_logs").select("*").eq("id", logId).eq("business_id", businessId).maybeSingle();
  if (!log) throw new HttpError(404, "Not found", "not_found");
  if (log.state !== "proposed") throw new HttpError(409, "Already decided", "invalid_state");

  if (action === "dismiss") {
    const { data } = await db.from("optimization_logs").update({ state: "dismissed", decided_by: userId, decided_at: new Date().toISOString() })
      .eq("id", logId).select("*").single();
    await audit({ actorId: userId, businessId, action: "optimization.dismissed", entityType: "optimization_log", entityId: logId, req });
    return data;
  }

  if (Date.now() - new Date(log.created_at).getTime() > 72 * 3_600_000) throw new HttpError(409, "Proposal expired", "proposal_expired");
  const c = await loadCampaign(businessId, log.campaign_id);
  if (c.status !== "active") throw new HttpError(409, "Campaign is not active", "invalid_state");

  const ctx = await loadContext(c);
  const p = log.proposed_change ?? {};
  const decision: Decision = p.action === "pause"
    ? { action: "pause", pct: 0, new_lifetime_budget_cents: null, reason: log.reason, source: "ai", rationale: log.ai_rationale }
    : boundDecision({ action: p.action, pct: p.pct, rationale: log.ai_rationale }, ctx.metrics, ctx.rules, ctx.facts,
      { committedOthersCents: ctx.committedOthers, durationDays: ctx.durationDays, minDailyCents: 100 });
  if (decision.action === "keep") throw new HttpError(409, "No longer allowed by your limits", "caps_reached");

  return await execute(c, decision, { before_state: { lifetime_budget_cents: ctx.facts.lifetime_budget_cents, status: c.status } }, "applied", userId, logId);
}

// ---------------------------------------------------------------------------
async function runCron() {
  const started = Date.now();
  const { data, error } = await adminClient().from("campaigns").select(SELECT)
    .eq("status", "active").not("build_state->>adset_id", "is", null)
    .order("last_optimized_at", { ascending: true, nullsFirst: true }).limit(40);
  if (error) throw error;
  const r = await runPool(data ?? [], 3, async (c) => { await evaluate(c, { manual: false }); });
  console.log(JSON.stringify({ job: "optimization", campaigns: data?.length ?? 0, ...r, ms: Date.now() - started }));
  return { campaigns: data?.length ?? 0, ...r };
}
