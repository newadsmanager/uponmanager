// meta-insights — imports daily campaign performance and review status from Meta.
//
//   POST { action: "sync", campaign_id? }   (auth)   → sync one campaign or all live ones
//   POST { action: "cron" } + x-cron-secret          → scheduled job across all businesses

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, rateLimit, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { isCronRequest, runPool } from "../_shared/cron.ts";
import { metaForBusiness, type MetaContext } from "../_shared/meta-connection.ts";
import { type CampaignRow, refreshCampaignStatus } from "../_shared/campaign-status.ts";
import { syncCampaignInsights } from "../_shared/insights.ts";

const SELECT = "*, ad_accounts(connection_id)";
const LIVE = ["in_review", "active", "paused", "error"];

serve("meta-insights", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  if (isCronRequest(req)) return json(req, await runCron());

  const { user } = await requireUser(req);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 20 });
  if (action !== "sync") throw new HttpError(400, "Unknown action", "validation_error");
  const business = await requireBusiness(user.id, body.business_id);
  await rateLimit(`insights:${user.id}`, 6, 300);

  let q = adminClient().from("campaigns").select(SELECT).eq("business_id", business.id).not("meta_campaign_id", "is", null);
  if (body.campaign_id !== undefined) {
    if (typeof body.campaign_id !== "string" || !UUID_RE.test(body.campaign_id)) throw new HttpError(400, "Invalid campaign_id", "validation_error");
    q = q.eq("id", body.campaign_id);
  } else {
    q = q.in("status", [...LIVE, "completed"]);
  }
  const { data: campaigns, error } = await q.limit(50);
  if (error) throw error;

  const metaCache = new Map<string, MetaContext>();
  let days = 0;
  const result = await runPool(campaigns ?? [], 3, async (c) => {
    days += await processCampaign(c, metaCache);
  });
  return json(req, { campaigns: campaigns?.length ?? 0, days, failed: result.failed });
});

async function processCampaign(c: CampaignRow, cache: Map<string, MetaContext>): Promise<number> {
  const key = c.ad_accounts?.connection_id ?? c.business_id;
  let meta = cache.get(key);
  if (!meta) {
    meta = await metaForBusiness(c.business_id, c.ad_accounts?.connection_id);
    cache.set(key, meta);
  }
  if (LIVE.includes(c.status)) c.status = await refreshCampaignStatus(c, meta);
  return await syncCampaignInsights(c, meta);
}

async function runCron() {
  const started = Date.now();
  // Oldest-synced first; completed campaigns get a few days of late-attribution updates.
  const recentEnd = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const { data, error } = await adminClient().from("campaigns").select(SELECT)
    .not("meta_campaign_id", "is", null)
    .or(`status.in.(${LIVE.join(",")}),and(status.eq.completed,end_time.gte.${recentEnd})`)
    .order("insights_synced_at", { ascending: true, nullsFirst: true })
    .limit(60);
  if (error) throw error;
  const cache = new Map<string, MetaContext>();
  const r = await runPool(data ?? [], 4, async (c) => { await processCampaign(c, cache); });
  console.log(JSON.stringify({ job: "insights", campaigns: data?.length ?? 0, ...r, ms: Date.now() - started }));
  return { campaigns: data?.length ?? 0, ...r };
}
