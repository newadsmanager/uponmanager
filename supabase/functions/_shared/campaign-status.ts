// Shared campaign status refresh — used by the "Check status" button, the scheduled
// insights job and Meta webhooks. Notifies the owner when review results arrive.
import { adminClient, notify } from "./supabase.ts";
import type { MetaContext } from "./meta-connection.ts";

// deno-lint-ignore no-explicit-any
export type CampaignRow = Record<string, any>;

export function mapStatus(campaignEff: string, adEff: string | undefined, ended: boolean): string {
  if (["DELETED", "ARCHIVED"].includes(campaignEff)) return "deleted";
  if (campaignEff === "PAUSED") return "paused";
  if (adEff === "DISAPPROVED") return "rejected";
  if (["WITH_ISSUES", "ADSET_PAUSED_WITH_ISSUES"].includes(campaignEff) || adEff === "WITH_ISSUES") return "error";
  if (["PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED"].includes(adEff ?? "") || campaignEff === "IN_PROCESS") return "in_review";
  if (campaignEff === "ACTIVE") return ended ? "completed" : "active";
  return "in_review";
}

const NOTICES: Record<string, { type: "success" | "error" | "warning"; title: { en: string; ar: string }; body: { en: string; ar: string } }> = {
  active: {
    type: "success",
    title: { en: "Ad approved and running", ar: "تمت الموافقة على الإعلان وبدأ العرض" },
    body: { en: "Meta approved your ad. Results will appear in Analytics.", ar: "وافقت Meta على إعلانك. ستظهر النتائج في التحليلات." },
  },
  rejected: {
    type: "error",
    title: { en: "Ad rejected by Meta", ar: "رفضت Meta الإعلان" },
    body: { en: "Open the campaign to see Meta's feedback.", ar: "افتح الحملة للاطلاع على ملاحظات Meta." },
  },
  error: {
    type: "warning",
    title: { en: "Campaign needs attention", ar: "الحملة تحتاج إلى انتباه" },
    body: { en: "Meta reported an issue that stops delivery.", ar: "أبلغت Meta عن مشكلة توقف عرض الإعلان." },
  },
};

/** Reads Meta's current status (or simulates it) and stores it. Returns the new status. */
export async function refreshCampaignStatus(c: CampaignRow, meta: MetaContext): Promise<string> {
  const db = adminClient();
  const s = c.build_state ?? {};
  if (!s.campaign_id || ["deleted", "draft", "publishing", "ready"].includes(c.status)) return c.status;

  const ended = Boolean(c.end_time && new Date(c.end_time) < new Date());
  let status = c.status as string;
  let review: string | null = null;
  let reasons: unknown = null;
  const patch: Record<string, unknown> = { last_synced_at: new Date().toISOString() };

  if (meta.simulated) {
    // Simulation: Meta "approves" the ad 2 minutes after publishing.
    if (c.status === "in_review" && c.published_at && Date.now() - new Date(c.published_at).getTime() > 120_000) {
      status = ended ? "completed" : "active";
      review = "ACTIVE";
    } else if (c.status === "active" && ended) status = "completed";
  } else {
    const camp = await meta.client.get<{ effective_status: string }>(s.campaign_id, { fields: "effective_status,configured_status" });
    let adEff: string | undefined;
    if (s.ad_id) {
      const ad = await meta.client.get<{ effective_status: string; ad_review_feedback?: unknown; issues_info?: unknown }>(
        s.ad_id, { fields: "effective_status,ad_review_feedback,issues_info" });
      adEff = ad.effective_status;
      review = ad.effective_status;
      reasons = ad.ad_review_feedback ?? ad.issues_info ?? null;
    }
    status = mapStatus(camp.effective_status, adEff, ended);
    patch.meta_effective_status = camp.effective_status;
  }

  patch.status = status;
  await db.from("campaigns").update(patch).eq("id", c.id);
  if (review) {
    const { data: sets } = await db.from("ad_sets").select("id").eq("campaign_id", c.id);
    if (sets?.length) {
      await db.from("advertisements").update({ review_status: review, rejection_reasons: reasons, status }).in("ad_set_id", sets.map((x) => x.id));
      await db.from("ad_sets").update({ status }).eq("campaign_id", c.id);
    }
  }

  if (status !== c.status && NOTICES[status] && c.created_by) {
    const n = NOTICES[status];
    await notify(c.created_by, c.business_id, { ...n, link: `/dashboard/campaign-details.html?id=${c.id}` });
  }
  return status;
}
