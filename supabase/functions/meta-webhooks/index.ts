// meta-webhooks — receives Meta ad-account webhooks (with_issues_ad_objects,
// in_process_ad_objects) and refreshes the affected campaigns' status immediately,
// instead of waiting for the 3-hourly job.
//
//   GET  ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...   (Meta verification)
//   POST  JSON payload signed with X-Hub-Signature-256 (HMAC-SHA256 with the app secret)
//
// Deploy with verify_jwt = false. Secrets: META_APP_SECRET, META_WEBHOOK_VERIFY_TOKEN.

import { HttpError, serve } from "../_shared/http.ts";
import { adminClient } from "../_shared/supabase.ts";
import { hmacSha256Hex } from "../_shared/crypto.ts";
import { metaForBusiness } from "../_shared/meta-connection.ts";
import { refreshCampaignStatus } from "../_shared/campaign-status.ts";

const plain = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

serve("meta-webhooks", async (req) => {
  if (req.method === "GET") {
    const u = new URL(req.url);
    const expected = Deno.env.get("META_WEBHOOK_VERIFY_TOKEN") ?? "";
    if (u.searchParams.get("hub.mode") === "subscribe" && expected.length >= 16
      && safeEqual(u.searchParams.get("hub.verify_token") ?? "", expected)) {
      return plain(u.searchParams.get("hub.challenge") ?? "");
    }
    return plain("forbidden", 403);
  }
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");

  const raw = await req.text();
  if (raw.length > 512_000) return plain("too large", 413);
  const secret = Deno.env.get("META_APP_SECRET") ?? "";
  const signature = req.headers.get("x-hub-signature-256") ?? "";
  const expected = `sha256=${await hmacSha256Hex(secret, raw)}`;
  if (!secret || !safeEqual(signature, expected)) return plain("invalid signature", 401);

  let payload: { object?: string; entry?: { id: string; changes?: { field: string; value: unknown }[] }[] };
  try { payload = JSON.parse(raw); } catch { return plain("bad json", 400); }
  if (payload.object !== "ad_account") return plain("ignored");

  const db = adminClient();
  const accountIds = new Set<string>();
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      await db.from("meta_webhook_events").insert({ object: payload.object, entry_id: entry.id, field: change.field, payload: change });
    }
    if (entry.id) accountIds.add(entry.id.startsWith("act_") ? entry.id : `act_${entry.id}`);
  }

  // Refresh live campaigns of the affected ad accounts (bounded work per delivery).
  for (const act of [...accountIds].slice(0, 10)) {
    const { data: accounts } = await db.from("ad_accounts").select("id, business_id, connection_id").eq("meta_ad_account_id", act);
    for (const acc of accounts ?? []) {
      const { data: campaigns } = await db.from("campaigns").select("*")
        .eq("ad_account_id", acc.id).in("status", ["in_review", "active", "paused", "error"]).limit(20);
      if (!campaigns?.length) continue;
      try {
        const meta = await metaForBusiness(acc.business_id, acc.connection_id);
        for (const c of campaigns) await refreshCampaignStatus(c, meta);
      } catch (err) {
        console.error("webhook refresh failed", act, (err as Error).message);
      }
    }
  }
  await db.from("meta_webhook_events").update({ processed_at: new Date().toISOString() })
    .in("entry_id", (payload.entry ?? []).map((e) => e.id)).is("processed_at", null);
  return plain("ok");
});
