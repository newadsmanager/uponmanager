// Daily performance import from the Meta Insights API (or deterministic simulation).
import { adminClient } from "./supabase.ts";
import type { MetaContext } from "./meta-connection.ts";
import type { CampaignRow } from "./campaign-status.ts";

interface MetaAction { action_type: string; value: string }
interface MetaInsight {
  date_start: string;
  impressions?: string;
  reach?: string;
  clicks?: string;
  inline_link_clicks?: string;
  spend?: string;
  actions?: MetaAction[];
  purchase_roas?: MetaAction[];
}

const LEAD_TYPES = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead"];
const PURCHASE_TYPES = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase"];

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const num = (v: unknown) => Number(v ?? 0) || 0;

function sumActions(actions: MetaAction[] | undefined, types: string[]): number {
  if (!actions) return 0;
  // Prefer the first matching type to avoid double counting overlapping action types.
  for (const t of types) {
    const hit = actions.find((a) => a.action_type === t);
    if (hit) return num(hit.value);
  }
  return 0;
}

/** Date window to (re)fetch: full history on first sync, then the last 3 days (late attribution). */
export function syncWindow(c: CampaignRow, now = new Date()): { since: string; until: string } | null {
  const startedAt = new Date(c.published_at ?? c.start_time);
  const earliest = new Date(now.getTime() - 89 * 86_400_000);
  const end = new Date(c.end_time);
  const untilDate = end < now ? end : now;
  let sinceDate = startedAt > earliest ? startedAt : earliest;
  if (c.insights_synced_at) {
    const recent = new Date(now.getTime() - 3 * 86_400_000);
    if (recent > sinceDate) sinceDate = recent;
  }
  if (sinceDate > untilDate) return null;
  return { since: ymd(sinceDate), until: ymd(untilDate) };
}

function toRow(c: CampaignRow, i: MetaInsight, simulated: boolean) {
  const impressions = num(i.impressions);
  const linkClicks = i.inline_link_clicks !== undefined ? num(i.inline_link_clicks) : num(i.clicks);
  const spend = Math.round(num(i.spend) * 100) / 100;
  const reach = num(i.reach);
  const results = c.objective === "OUTCOME_AWARENESS" ? reach : linkClicks;
  return {
    business_id: c.business_id,
    campaign_id: c.id,
    level: "campaign",
    entity_meta_id: c.meta_campaign_id,
    date_start: i.date_start,
    impressions,
    reach,
    clicks: linkClicks,
    ctr: impressions ? Math.round((linkClicks / impressions) * 1e6) / 1e4 : null,
    cpc: linkClicks ? Math.round((spend / linkClicks) * 1e4) / 1e4 : null,
    cpm: impressions ? Math.round((spend / impressions) * 1e7) / 1e4 : null,
    spend,
    leads: sumActions(i.actions, LEAD_TYPES),
    conversions: sumActions(i.actions, PURCHASE_TYPES),
    cost_per_result: results ? Math.round((spend / results) * 1e4) / 1e4 : null,
    roas: i.purchase_roas?.[0] ? num(i.purchase_roas[0].value) : null,
    raw: i,
    is_simulated: simulated,
  };
}

/** Pulls insights for one campaign and upserts daily rows. Returns the number of days stored. */
export async function syncCampaignInsights(c: CampaignRow, meta: MetaContext): Promise<number> {
  if (!c.meta_campaign_id || !["active", "paused", "completed", "error"].includes(c.status)) return 0;
  const win = syncWindow(c);
  if (!win) return 0;

  const data: MetaInsight[] = meta.simulated
    ? simulateInsights(c, win)
    : await meta.client.getAll<MetaInsight>(`${c.meta_campaign_id}/insights`, {
      fields: "impressions,reach,clicks,inline_link_clicks,spend,actions,purchase_roas",
      time_increment: 1,
      time_range: { since: win.since, until: win.until },
      level: "campaign",
      limit: 100,
    }, 5);

  const rows = data.filter((i) => i.date_start).map((i) => toRow(c, i, meta.simulated));
  const db = adminClient();
  if (rows.length) {
    const { error } = await db.from("campaign_performance").upsert(rows, { onConflict: "campaign_id,level,entity_meta_id,date_start" });
    if (error) throw error;
  }
  await db.from("campaigns").update({ insights_synced_at: new Date().toISOString() }).eq("id", c.id);
  return rows.length;
}

// ---------------------------------------------------------------------------
// Simulation: plausible, deterministic numbers that never exceed the lifetime cap.
// ---------------------------------------------------------------------------
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

export function simulateInsights(c: CampaignRow, win: { since: string; until: string }): MetaInsight[] {
  const durationDays = Math.max(1, Math.round((new Date(c.end_time).getTime() - new Date(c.start_time).getTime()) / 86_400_000));
  const lifetime = Number(c.lifetime_budget_cents ?? c.max_spend_cents) / 100;
  const daily = lifetime / durationDays;
  const out: MetaInsight[] = [];
  let cumulative = 0;
  const first = new Date((c.published_at ?? c.start_time).slice(0, 10) + "T00:00:00Z");
  const last = new Date(win.until + "T00:00:00Z");
  for (let d = new Date(first); d <= last; d = new Date(d.getTime() + 86_400_000)) {
    const date = ymd(d);
    const rnd = seeded(`${c.id}:${date}`);
    const isToday = date === ymd(new Date());
    const dayShare = isToday ? Math.max(0.05, new Date().getUTCHours() / 24) : 1;
    let spend = daily * (0.78 + rnd() * 0.2) * dayShare;
    if (c.status === "paused" && isToday) spend = 0;
    spend = Math.max(0, Math.min(spend, lifetime - cumulative));
    cumulative += spend;
    const cpm = 2 + rnd() * 2.5;
    const impressions = Math.round((spend / cpm) * 1000);
    const ctr = (c.objective === "OUTCOME_AWARENESS" ? 0.4 : 0.9) + rnd() * 1.4;
    const clicks = Math.round(impressions * ctr / 100);
    if (date >= win.since) {
      out.push({
        date_start: date,
        impressions: String(impressions),
        reach: String(Math.round(impressions * (0.68 + rnd() * 0.12))),
        clicks: String(Math.round(clicks * 1.3)),
        inline_link_clicks: String(clicks),
        spend: spend.toFixed(2),
      });
    }
  }
  return out;
}
