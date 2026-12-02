// meta-campaigns — builds, publishes and manages campaigns through the Meta Marketing API.
//
//   POST { action: "create", recommendation_id, ad_account_id, page_id, instagram_account_id?, overrides?, publish? }
//   POST { action: "create", campaign_id, publish? }     ← resume an interrupted build
//   POST { action: "publish" | "pause" | "delete" | "refresh", campaign_id }
//
// Safety model
//   • Everything is created on Meta PAUSED first. Publishing is a separate, checked step.
//   • Publishing requires: autonomous publishing ON + acknowledged, daily & monthly caps,
//     budget within caps (including money already committed this month), active
//     subscription, no maintenance mode.
//   • The ad set uses a LIFETIME budget + end time, so Meta cannot spend more than the
//     authorized total for the campaign.
//   • "Created" never means "approved": status goes to in_review until Meta reports ACTIVE.

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, notify, rateLimit, requireActiveSubscription, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { isTokenError } from "../_shared/meta.ts";
import { metaForBusiness, type MetaContext } from "../_shared/meta-connection.ts";
import { applyOverrides, buildMetaTargeting, type CampaignConfig, toMetaAmount } from "../_shared/campaign-rules.ts";
import { refreshCampaignStatus } from "../_shared/campaign-status.ts";

const BUCKET = "creatives";
const START_DELAY_MINUTES = 10;

serve("meta-campaigns", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const { user } = await requireUser(req);
  const body = await readJson(req, 32_000);
  const action = requireString(body.action, "action", { max: 20 });
  const business = await requireBusiness(user.id, body.business_id, action === "refresh" ? "viewer" : "editor");
  await rateLimit(`meta-campaigns:${user.id}`, 30, 300);
  if (action === "create") await requireActiveSubscription(business.id);

  switch (action) {
    case "create": return await create(req, user.id, business.id, body);
    case "publish": return await publishAction(req, user.id, business.id, body.campaign_id);
    case "pause": return await pause(req, user.id, business.id, body.campaign_id);
    case "delete": return await remove(req, user.id, business.id, body.campaign_id);
    case "refresh": return await refresh(req, business.id, body.campaign_id);
    default: throw new HttpError(400, "Unknown action", "validation_error");
  }
});

// ---------------------------------------------------------------------------
// Loading helpers
// ---------------------------------------------------------------------------
const CAMPAIGN_SELECT = `*, ad_accounts(id, meta_ad_account_id, currency, connection_id, account_status),
  facebook_pages(id, meta_page_id), instagram_accounts(id, meta_ig_user_id),
  uploaded_creatives(id, storage_path, media_type, file_name)`;

// deno-lint-ignore no-explicit-any
type CampaignRow = Record<string, any>;

async function loadCampaign(businessId: string, id: unknown): Promise<CampaignRow> {
  if (typeof id !== "string" || !UUID_RE.test(id)) throw new HttpError(400, "Invalid campaign_id", "validation_error");
  const { data, error } = await adminClient().from("campaigns").select(CAMPAIGN_SELECT)
    .eq("id", id).eq("business_id", businessId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Campaign not found", "not_found");
  return data;
}

async function loadOwned(table: string, businessId: string, id: unknown, columns: string) {
  if (typeof id !== "string" || !UUID_RE.test(id)) throw new HttpError(400, `Invalid ${table} id`, "validation_error");
  const { data, error } = await adminClient().from(table).select(columns).eq("id", id).eq("business_id", businessId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, `${table} not found`, "not_found");
  // deno-lint-ignore no-explicit-any
  return data as Record<string, any>;
}

async function saveCampaign(id: string, patch: Record<string, unknown>) {
  const { error } = await adminClient().from("campaigns").update(patch).eq("id", id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// create (and resume)
// ---------------------------------------------------------------------------
async function create(req: Request, userId: string, businessId: string, body: Record<string, unknown>) {
  const db = adminClient();
  let campaign: CampaignRow;

  if (body.campaign_id) {
    campaign = await loadCampaign(businessId, body.campaign_id);
    if (!["publishing", "error"].includes(campaign.status)) throw new HttpError(409, "Nothing to resume", "invalid_state");
  } else {
    const rec = await loadOwned("ai_campaign_recommendations", businessId, body.recommendation_id, "id, status, recommendation, creative_id, is_simulated");
    if (rec.status !== "validated") throw new HttpError(409, "This recommendation is not validated", "recommendation_not_validated");

    const account = await loadOwned("ad_accounts", businessId, body.ad_account_id, "id, meta_ad_account_id, currency, connection_id, account_status, is_selected, is_simulated");
    const page = await loadOwned("facebook_pages", businessId, body.page_id, "id, meta_page_id, is_selected, connection_id");
    if (!account.is_selected || !page.is_selected) throw new HttpError(409, "Select this ad account and Page first", "not_selected");
    if (account.account_status !== 1) throw new HttpError(409, "Ad account is not active", "ad_account_inactive");
    if (page.connection_id !== account.connection_id) throw new HttpError(409, "Ad account and Facebook Page must belong to the same Meta connection", "meta_connection_mismatch");
    let igId: string | null = null;
    if (body.instagram_account_id) {
      const ig = await loadOwned("instagram_accounts", businessId, body.instagram_account_id, "id, page_id");
      if (ig.page_id !== page.id) throw new HttpError(400, "Instagram account must belong to the selected Page", "instagram_page_mismatch");
      igId = ig.id;
    }

    // Plan limit: campaigns
    const { data: limits } = await db.rpc("get_plan_limits", { p_business_id: businessId });
    const { count } = await db.from("campaigns").select("id", { count: "exact", head: true })
      .eq("business_id", businessId).neq("status", "deleted");
    if (limits?.campaigns && (count ?? 0) >= Number(limits.campaigns)) {
      throw new HttpError(402, "Campaign limit reached", "plan_limit_campaigns");
    }

    const { config, errors } = applyOverrides(rec.recommendation as CampaignConfig, body.overrides as Record<string, unknown>);
    if (errors.length) throw new HttpError(400, "Invalid edits", "input_invalid", { errors });
    if (account.currency && account.currency !== config.budget.currency) {
      throw new HttpError(409, "Ad account currency differs from your business currency", "currency_mismatch",
        { account_currency: account.currency, business_currency: config.budget.currency });
    }

    const rules = await loadRules(businessId);
    const capErrors = budgetCapErrors(config, rules);
    if (capErrors.length) throw new HttpError(409, "Budget exceeds your limits", capErrors[0], { errors: capErrors });

    const meta = await metaForBusiness(businessId, account.connection_id);
    const acct = await meta.client.get<{ min_daily_budget?: number }>(account.meta_ad_account_id, { fields: "min_daily_budget,currency" });
    const minDaily = Number(acct.min_daily_budget) || 0;
    if (minDaily && toMetaAmount(config.budget.daily_budget_cents, config.budget.currency) < minDaily) {
      throw new HttpError(409, "Daily budget is below Meta's minimum", "budget_below_meta_minimum", { min_daily_budget: minDaily });
    }

    const start = new Date(Date.now() + START_DELAY_MINUTES * 60_000);
    const end = new Date(start.getTime() + config.budget.duration_days * 86_400_000);
    const { data: inserted, error } = await db.from("campaigns").insert({
      business_id: businessId,
      ad_account_id: account.id,
      recommendation_id: rec.id,
      creative_id: rec.creative_id,
      page_id: page.id,
      instagram_account_id: igId,
      name: config.name,
      objective: config.objective,
      status: "publishing",
      currency: config.budget.currency,
      lifetime_budget_cents: config.budget.lifetime_budget_cents,
      max_spend_cents: config.budget.lifetime_budget_cents,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      is_autonomous: body.publish === true,
      is_simulated: meta.simulated,
      config,
      build_state: {},
      created_by: userId,
    }).select("id").single();
    if (error) throw error;
    await db.from("ai_campaign_recommendations").update({ status: "applied" }).eq("id", rec.id);
    await audit({ actorId: userId, businessId, action: "campaign.created", entityType: "campaign", entityId: inserted.id, req, metadata: { simulated: meta.simulated } });
    campaign = await loadCampaign(businessId, inserted.id);
  }

  const meta = await metaForBusiness(businessId, campaign.ad_accounts.connection_id);
  const outcome = await build(campaign, meta);
  campaign = await loadCampaign(businessId, campaign.id);
  if (outcome === "video_processing") {
    return json(req, { campaign: strip(campaign), pending: "video_processing" });
  }

  let published = false;
  let blocked: string | null = null;
  if (body.publish === true) {
    blocked = await publishBlockers(campaign);
    if (!blocked) {
      await doPublish(req, userId, campaign, meta, "ai");
      published = true;
      campaign = await loadCampaign(businessId, campaign.id);
    }
  }
  return json(req, { campaign: strip(campaign), published, publish_blocked: blocked });
}

/** Never return internal joins/tokens wholesale. */
function strip(c: CampaignRow) {
  const { ad_accounts: _a, facebook_pages: _p, instagram_accounts: _i, uploaded_creatives: _u, ...rest } = c;
  return rest;
}

// ---------------------------------------------------------------------------
// Resumable build: media → campaign → ad set → creative → ad (all PAUSED)
// ---------------------------------------------------------------------------
async function build(c: CampaignRow, meta: MetaContext): Promise<"done" | "video_processing"> {
  const db = adminClient();
  const cfg = c.config as CampaignConfig;
  const act = c.ad_accounts.meta_ad_account_id as string;
  const state: Record<string, string> = { ...(c.build_state ?? {}) };
  const persist = async (patch: Record<string, string>) => {
    Object.assign(state, patch);
    await saveCampaign(c.id, { build_state: state });
  };
  let step = "media";

  try {
    const creative = c.uploaded_creatives;
    if (!creative) throw new HttpError(409, "The creative was deleted", "creative_missing");

    // 1. Media
    if (creative.media_type === "image" && !state.image_hash) {
      const hash = await uploadImage(meta, act, creative.storage_path);
      await persist({ image_hash: hash });
    }
    if (creative.media_type === "video") {
      if (!state.thumb_hash) {
        const { data: an } = await db.from("ai_analysis").select("frame_paths")
          .eq("creative_id", creative.id).eq("status", "completed").order("created_at", { ascending: false }).limit(1).maybeSingle();
        const frame = an?.frame_paths?.[0];
        if (!frame) throw new HttpError(409, "Analyze the video first", "analysis_required");
        await persist({ thumb_hash: await uploadImage(meta, act, frame) });
      }
      if (!state.video_id) {
        const { data: signed, error } = await db.storage.from(BUCKET).createSignedUrl(creative.storage_path, 3600);
        if (error) throw error;
        const v = await meta.client.post<{ id: string }>(`${act}/advideos`, { file_url: signed.signedUrl, name: creative.file_name });
        await persist({ video_id: v.id });
      }
      if (!state.video_ready) {
        const ready = await waitForVideo(meta, state.video_id, 60_000);
        if (!ready) {
          await saveCampaign(c.id, { status: "publishing", last_error: { code: "video_processing", step: "media" } });
          return "video_processing";
        }
        await persist({ video_ready: "1" });
      }
    }

    // 2. Campaign
    step = "campaign";
    if (!state.campaign_id) {
      const r = await meta.client.post<{ id: string }>(`${act}/campaigns`, {
        name: cfg.name,
        objective: cfg.objective,
        status: "PAUSED",
        special_ad_categories: [],
        is_adset_budget_sharing_enabled: false, // required since v24 when the budget is on the ad set
      });
      await persist({ campaign_id: r.id });
      await saveCampaign(c.id, { meta_campaign_id: r.id });
    }

    // 3. Ad set (lifetime budget = hard spending cap)
    step = "adset";
    if (!state.adset_id) {
      const targeting = buildMetaTargeting(cfg);
      const params: Record<string, unknown> = {
        name: `${cfg.name} – ad set`,
        campaign_id: state.campaign_id,
        lifetime_budget: toMetaAmount(cfg.budget.lifetime_budget_cents, cfg.budget.currency),
        start_time: c.start_time,
        end_time: c.end_time,
        billing_event: "IMPRESSIONS",
        optimization_goal: cfg.optimization_goal,
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        targeting,
        status: "PAUSED",
      };
      if (cfg.objective === "OUTCOME_TRAFFIC") params.destination_type = "WEBSITE";
      const r = await meta.client.post<{ id: string }>(`${act}/adsets`, params);
      await persist({ adset_id: r.id });
      await db.from("ad_sets").insert({
        business_id: c.business_id, campaign_id: c.id, meta_adset_id: r.id, name: params.name,
        optimization_goal: cfg.optimization_goal, billing_event: "IMPRESSIONS", targeting,
        placements: cfg.placements, lifetime_budget_cents: cfg.budget.lifetime_budget_cents,
        status: "ready", start_time: c.start_time, end_time: c.end_time,
      });
    }

    // 4. Ad creative
    step = "creative";
    if (!state.creative_id) {
      const cr = cfg.creative;
      const cta = { type: cr.call_to_action, value: { link: cr.destination_url } };
      const story: Record<string, unknown> = { page_id: c.facebook_pages.meta_page_id };
      if (c.instagram_accounts?.meta_ig_user_id) story.instagram_user_id = c.instagram_accounts.meta_ig_user_id;
      if (creative.media_type === "image") {
        story.link_data = {
          image_hash: state.image_hash, link: cr.destination_url, message: cr.primary_text,
          name: cr.headline, description: cr.description || undefined, call_to_action: cta,
        };
      } else {
        story.video_data = {
          video_id: state.video_id, image_hash: state.thumb_hash, message: cr.primary_text,
          title: cr.headline, link_description: cr.description || undefined, call_to_action: cta,
        };
      }
      const r = await meta.client.post<{ id: string }>(`${act}/adcreatives`, { name: `${cfg.name} – creative`, object_story_spec: story });
      await persist({ creative_id: r.id });
    }

    // 5. Ad
    step = "ad";
    if (!state.ad_id) {
      const r = await meta.client.post<{ id: string }>(`${act}/ads`, {
        name: `${cfg.name} – ad`, adset_id: state.adset_id, creative: { creative_id: state.creative_id }, status: "PAUSED",
      });
      await persist({ ad_id: r.id });
      const { data: adset } = await db.from("ad_sets").select("id").eq("meta_adset_id", state.adset_id).single();
      await db.from("advertisements").insert({
        business_id: c.business_id, ad_set_id: adset!.id, creative_id: creative.id, meta_ad_id: r.id,
        meta_creative_id: state.creative_id, name: `${cfg.name} – ad`, primary_text: cfg.creative.primary_text,
        headline: cfg.creative.headline, description: cfg.creative.description || null,
        call_to_action: cfg.creative.call_to_action, destination_url: cfg.creative.destination_url, status: "ready",
      });
    }

    await saveCampaign(c.id, { status: "ready", last_error: null });
    return "done";
  } catch (err) {
    const e = err as HttpError;
    await saveCampaign(c.id, {
      status: "error",
      last_error: { step, code: e.code ?? "error", message: String(e.message).slice(0, 500), details: e.details ?? null },
    });
    if (isTokenError(err)) {
      await adminClient().from("meta_connections").update({ status: "expired" }).eq("id", meta.connectionId);
      throw new HttpError(401, "Facebook authorization expired", "meta_token_expired");
    }
    throw err;
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

async function uploadImage(meta: MetaContext, act: string, path: string): Promise<string> {
  const { data, error } = await adminClient().storage.from(BUCKET).download(path);
  if (error || !data) throw new HttpError(500, "Could not read the image from storage", "storage_error");
  const bytes = new Uint8Array(await data.arrayBuffer());
  const r = await meta.client.post<{ images: Record<string, { hash: string }> }>(`${act}/adimages`, { bytes: toBase64(bytes) });
  const hash = Object.values(r.images ?? {})[0]?.hash;
  if (!hash) throw new HttpError(502, "Meta did not return an image hash", "meta_error");
  return hash;
}

async function waitForVideo(meta: MetaContext, videoId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await meta.client.get<{ status?: { video_status?: string } }>(videoId, { fields: "status" });
    const s = v.status?.video_status;
    if (s === "ready") return true;
    if (s === "error") throw new HttpError(422, "Meta could not process this video", "video_failed");
    await new Promise((r) => setTimeout(r, 5000));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Publishing guard rails
// ---------------------------------------------------------------------------
interface Rules {
  autonomous_publishing_enabled: boolean;
  publishing_acknowledged_at: string | null;
  max_daily_budget_cents: number | null;
  max_lifetime_budget_cents: number | null;
  max_monthly_spend_cents: number | null;
  currency: string;
}

async function loadRules(businessId: string): Promise<Rules> {
  const { data, error } = await adminClient().from("optimization_rules").select("*").eq("business_id", businessId).single();
  if (error) throw error;
  return data as Rules;
}

function budgetCapErrors(cfg: CampaignConfig, r: Rules): string[] {
  const e: string[] = [];
  if (r.max_daily_budget_cents && cfg.budget.daily_budget_cents > r.max_daily_budget_cents) e.push("daily_cap_exceeded");
  if (r.max_lifetime_budget_cents && cfg.budget.lifetime_budget_cents > r.max_lifetime_budget_cents) e.push("lifetime_cap_exceeded");
  if (r.max_monthly_spend_cents && cfg.budget.lifetime_budget_cents > r.max_monthly_spend_cents) e.push("monthly_cap_exceeded");
  return e;
}

/** Returns a reason code when publishing is not allowed, or null. */
async function publishBlockers(c: CampaignRow): Promise<string | null> {
  const db = adminClient();
  if (!["ready", "paused"].includes(c.status)) return "invalid_state";
  if (c.end_time && new Date(c.end_time) <= new Date()) return "campaign_ended";

  const { data: maint } = await db.from("system_settings").select("value").eq("key", "maintenance_mode").maybeSingle();
  if (maint?.value === true) return "maintenance";

  const { data: sub } = await db.from("subscriptions").select("status, trial_ends_at").eq("business_id", c.business_id).maybeSingle();
  if (!sub || !["trialing", "active"].includes(sub.status)) return "subscription_inactive";
  if (sub.status === "trialing" && sub.trial_ends_at && new Date(sub.trial_ends_at) < new Date()) return "subscription_inactive";

  const r = await loadRules(c.business_id);
  if (!r.autonomous_publishing_enabled || !r.publishing_acknowledged_at) return "autonomous_publishing_off";
  if (!r.max_daily_budget_cents || !r.max_monthly_spend_cents) return "spending_caps_missing";
  if (r.currency !== c.currency) return "currency_mismatch";

  const capErr = budgetCapErrors(c.config as CampaignConfig, r);
  if (capErr.length) return capErr[0];

  const { data: committed } = await db.rpc("get_committed_spend", { p_business_id: c.business_id, p_exclude_campaign: c.id });
  if (Number(committed ?? 0) + Number(c.max_spend_cents) > r.max_monthly_spend_cents) return "monthly_cap_exceeded";
  return null;
}

async function doPublish(req: Request, userId: string, c: CampaignRow, meta: MetaContext, actor: "user" | "ai") {
  const s = c.build_state ?? {};
  if (!s.campaign_id || !s.adset_id || !s.ad_id) throw new HttpError(409, "The campaign is not fully built", "invalid_state");
  await meta.client.post(s.ad_id, { status: "ACTIVE" });
  await meta.client.post(s.adset_id, { status: "ACTIVE" });
  await meta.client.post(s.campaign_id, { status: "ACTIVE" });

  const now = new Date().toISOString();
  await saveCampaign(c.id, { status: "in_review", published_at: c.published_at ?? now, last_error: null });
  const db = adminClient();
  await db.from("ad_sets").update({ status: "in_review" }).eq("campaign_id", c.id);
  const { data: sets } = await db.from("ad_sets").select("id").eq("campaign_id", c.id);
  if (sets?.length) await db.from("advertisements").update({ status: "in_review", review_status: "PENDING_REVIEW" }).in("ad_set_id", sets.map((x) => x.id));

  await audit({ actorId: userId, actorType: actor, businessId: c.business_id, action: "campaign.published", entityType: "campaign", entityId: c.id, req, metadata: { simulated: meta.simulated, max_spend_cents: c.max_spend_cents } });
  await notify(userId, c.business_id, {
    type: "info",
    title: meta.simulated
      ? { en: "Simulated campaign published", ar: "تم نشر حملة تجريبية (محاكاة)" }
      : { en: "Campaign submitted to Meta", ar: "تم إرسال الحملة إلى Meta" },
    body: { en: `"${c.name}" is waiting for Meta's ad review.`, ar: `الحملة «${c.name}» بانتظار مراجعة Meta للإعلان.` },
    link: `/dashboard/campaign-details.html?id=${c.id}`,
  });
}

async function publishAction(req: Request, userId: string, businessId: string, id: unknown) {
  const c = await loadCampaign(businessId, id);
  const blocked = await publishBlockers(c);
  if (blocked) throw new HttpError(409, "Publishing is not allowed", blocked);
  const meta = await metaForBusiness(businessId, c.ad_accounts.connection_id);
  await doPublish(req, userId, c, meta, "user");
  return json(req, { campaign: strip(await loadCampaign(businessId, c.id)), published: true });
}

async function pause(req: Request, userId: string, businessId: string, id: unknown) {
  const c = await loadCampaign(businessId, id);
  if (!["in_review", "active"].includes(c.status)) throw new HttpError(409, "Only running campaigns can be paused", "invalid_state");
  const meta = await metaForBusiness(businessId, c.ad_accounts.connection_id);
  await meta.client.post(c.build_state.campaign_id, { status: "PAUSED" });
  await saveCampaign(c.id, { status: "paused" });
  await audit({ actorId: userId, businessId, action: "campaign.paused", entityType: "campaign", entityId: c.id, req });
  return json(req, { campaign: strip(await loadCampaign(businessId, c.id)) });
}

async function remove(req: Request, userId: string, businessId: string, id: unknown) {
  const c = await loadCampaign(businessId, id);
  if (c.status === "deleted") return json(req, { campaign: strip(c) });
  if (c.build_state?.campaign_id) {
    const meta = await metaForBusiness(businessId, c.ad_accounts.connection_id);
    try {
      await meta.client.delete(c.build_state.campaign_id);
    } catch (err) {
      // Already gone on Meta → fine; anything else is a real error.
      if (!(err instanceof HttpError && /does not exist|cannot be loaded/i.test(err.message))) throw err;
    }
  }
  await saveCampaign(c.id, { status: "deleted" });
  await audit({ actorId: userId, businessId, action: "campaign.deleted", entityType: "campaign", entityId: c.id, req });
  return json(req, { campaign: strip(await loadCampaign(businessId, c.id)) });
}

// ---------------------------------------------------------------------------
// Status refresh (Meta review / delivery status) — shared with cron + webhooks
// ---------------------------------------------------------------------------
async function refresh(req: Request, businessId: string, id: unknown) {
  const c = await loadCampaign(businessId, id);
  if (c.build_state?.campaign_id && !["deleted", "draft", "publishing", "ready"].includes(c.status)) {
    const meta = await metaForBusiness(businessId, c.ad_accounts.connection_id);
    await refreshCampaignStatus(c, meta);
  }
  return json(req, { campaign: strip(await loadCampaign(businessId, c.id)) });
}
