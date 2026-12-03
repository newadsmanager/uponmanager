// meta-accounts — pulls ad accounts, Facebook Pages and linked Instagram
// professional accounts for a connection into the database.
//
//   POST { action: "sync", connection_id }  (auth) → { ad_accounts, pages, instagram_accounts, simulated }

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, rateLimit, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { decryptSecret } from "../_shared/crypto.ts";
import { isTokenError, MetaClient, metaConfig } from "../_shared/meta.ts";

interface MetaAdAccount { id: string; name: string; currency?: string; timezone_name?: string; account_status?: number }
interface MetaPage {
  id: string;
  name: string;
  category?: string;
  picture?: { data?: { url?: string } };
  instagram_business_account?: { id: string; username?: string; profile_picture_url?: string };
}
interface MetaIgMedia {
  id: string;
  caption?: string;
  media_type?: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  media_url?: string;
  thumbnail_url?: string;
  permalink?: string;
}

interface MetaFeedItem {
  id: string;
  message?: string;
  full_picture?: string;
  permalink_url?: string;
  attachments?: { data?: { media?: { image?: { src?: string } } }[] };
}

serve("meta-accounts", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const { user } = await requireUser(req);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 20 });
  if (action !== "sync") throw new HttpError(400, "Unknown action", "validation_error");

  const connectionId = body.connection_id;
  if (typeof connectionId !== "string" || !UUID_RE.test(connectionId)) {
    throw new HttpError(400, "Invalid connection_id", "validation_error");
  }
  await rateLimit(`meta-sync:${user.id}`, 6, 300);
  const business = await requireBusiness(user.id, body.business_id, "admin");

  const db = adminClient();
  const { data: conn, error } = await db
    .from("meta_connections")
    .select("id, business_id, access_token_encrypted, token_iv, is_simulated, status")
    .eq("id", connectionId)
    .eq("business_id", business.id)
    .maybeSingle();
  if (error) throw error;
  if (!conn) throw new HttpError(404, "Connection not found", "not_found");

  const cfg = metaConfig();
  if (conn.is_simulated !== cfg.simulated) {
    throw new HttpError(409,
      conn.is_simulated
        ? "This is a simulated connection but the server is in live mode. Disconnect it and connect a real account."
        : "This is a real connection but the server is in simulation mode.",
      "mode_mismatch");
  }

  const token = await decryptSecret(conn.access_token_encrypted, conn.token_iv);
  const meta = new MetaClient(token, cfg);

  let adAccounts: MetaAdAccount[];
  let pages: MetaPage[];
  try {
    [adAccounts, pages] = await Promise.all([
      meta.getAll<MetaAdAccount>("me/adaccounts", { fields: "id,name,currency,timezone_name,account_status", limit: 100 }),
      meta.getAll<MetaPage>("me/accounts", {
        fields: "id,name,category,picture{url},instagram_business_account{id,username,profile_picture_url}",
        limit: 100,
      }),
    ]);
  } catch (err) {
    if (isTokenError(err)) {
      await db.from("meta_connections").update({ status: "expired", last_error: "Token expired or revoked" }).eq("id", conn.id);
      throw new HttpError(401, "Your Facebook authorization expired. Please reconnect.", "meta_token_expired");
    }

    const metaCode = (err as HttpError).details && typeof (err as HttpError).details === "object"
      ? ( (err as HttpError).details as { meta_code?: number }).meta_code
      : undefined;

    if ([10, 200, 100].includes(Number(metaCode))) {
      await db.from("meta_connections").update({
        status: "error",
        last_error: "Meta API access blocked. The app needs required permissions and Meta App Review.",
      }).eq("id", conn.id);
      throw new HttpError(403,
        "Meta blocked API access. Confirm your app permissions, App Review status, and that this Facebook account is an app Admin, Developer, or Tester.",
        "meta_api_access_blocked",
        { meta_code: metaCode });
    }

    if (Number(metaCode) === 4) {
      throw new HttpError(429, "Meta temporarily rate-limited account sync. Please wait and try again.", "meta_rate_limited", { meta_code: metaCode });
    }

    await db.from("meta_connections").update({ last_error: (err as Error).message?.slice(0, 500) }).eq("id", conn.id);
    throw err;
  }

  const simulated = cfg.simulated;

  if (adAccounts.length) {
    const { error: e1 } = await db.from("ad_accounts").upsert(
      adAccounts.map((a) => ({
        business_id: conn.business_id,
        connection_id: conn.id,
        meta_ad_account_id: a.id,
        name: a.name,
        currency: a.currency ?? null,
        timezone_name: a.timezone_name ?? null,
        account_status: a.account_status ?? null,
        is_simulated: simulated,
      })),
      { onConflict: "business_id,meta_ad_account_id" },
    );
    if (e1) throw e1;
  }

  let igCount = 0;
  let importedMedia = 0;
  if (pages.length) {
    const { data: savedPages, error: e2 } = await db.from("facebook_pages").upsert(
      pages.map((p) => ({
        business_id: conn.business_id,
        connection_id: conn.id,
        meta_page_id: p.id,
        name: p.name,
        category: p.category ?? null,
        picture_url: p.picture?.data?.url || null,
        is_simulated: simulated,
      })),
      { onConflict: "business_id,meta_page_id" },
    ).select("id, meta_page_id");
    if (e2) throw e2;

    const pageIdByMeta = new Map((savedPages ?? []).map((p) => [p.meta_page_id, p.id]));
    const igRows = pages
      .filter((p) => p.instagram_business_account?.id)
      .map((p) => ({
        business_id: conn.business_id,
        page_id: pageIdByMeta.get(p.id),
        meta_ig_user_id: p.instagram_business_account!.id,
        username: p.instagram_business_account!.username ?? null,
        profile_picture_url: p.instagram_business_account!.profile_picture_url || null,
        is_simulated: simulated,
      }))
      .filter((r) => r.page_id);
    if (igRows.length) {
      const { error: e3 } = await db.from("instagram_accounts").upsert(igRows, { onConflict: "business_id,meta_ig_user_id" });
      if (e3) throw e3;
    }
    igCount = igRows.length;

    if (!simulated) {
      for (const page of pages) {
        try {
          const feed = await meta.getAll<MetaFeedItem>(`${page.id}/feed`, {
            fields: "id,message,full_picture,permalink_url,attachments{media{image{src}}}",
            limit: 25,
          });
          for (const post of feed) {
            const attachmentUrl = post.attachments?.data?.[0]?.media?.image?.src;
            const mediaUrl = post.full_picture || attachmentUrl;
            if (!mediaUrl) continue;
            if (await downloadProfileMedia(db, conn.business_id, user.id, "facebook", post.id, mediaUrl, token, post.message, post.permalink_url)) {
              importedMedia++;
            }
          }
        } catch (err) {
          console.warn("Facebook profile media sync skipped", page.id, String(err));
        }

        const ig = page.instagram_business_account;
        if (!ig?.id) continue;
        try {
          const media = await meta.getAll<MetaIgMedia>(`${ig.id}/media`, {
            fields: "id,caption,media_type,media_url,thumbnail_url,permalink",
            limit: 25,
          });
          for (const item of media) {
            const mediaUrl = item.media_url || item.thumbnail_url;
            if (!mediaUrl) continue;
            if (await downloadProfileMedia(db, conn.business_id, user.id, "instagram", item.id, mediaUrl, token, item.caption, item.permalink)) {
              importedMedia++;
            }
          }
        } catch (err) {
          console.warn("Instagram profile media sync skipped", ig.id, String(err));
        }
      }
    }
  }

  await db.from("meta_connections")
    .update({ last_synced_at: new Date().toISOString(), status: "active", last_error: null })
    .eq("id", conn.id);

  await audit({
    actorId: user.id, businessId: conn.business_id, action: "meta.accounts_synced",
    entityType: "meta_connection", entityId: conn.id, req,
    metadata: { ad_accounts: adAccounts.length, pages: pages.length, instagram: igCount, profile_media: importedMedia, simulated },
  });

  return json(req, { ad_accounts: adAccounts.length, pages: pages.length, instagram_accounts: igCount, profile_media: importedMedia, simulated });
});

async function downloadProfileMedia(
  db: ReturnType<typeof adminClient>,
  businessId: string,
  userId: string,
  platform: "facebook" | "instagram",
  metaId: string,
  mediaUrl: string,
  accessToken: string,
  caption?: string,
  sourceUrl?: string,
): Promise<boolean> {
  const url = new URL(mediaUrl);
  url.searchParams.set("access_token", accessToken);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  let res: Response;
  try {
    res = await fetch(url, { signal: controller.signal });
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) return false;

  const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const mediaType = mime.startsWith("video/") ? "video" : mime.startsWith("image/") ? "image" : null;
  if (!mediaType) return false;

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length || bytes.length > 524288000) return false;

  const ext = mediaType === "video"
    ? (mime.includes("quicktime") ? "mov" : mime.includes("webm") ? "webm" : "mp4")
    : (mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg");
  const storageMime = mediaType === "image"
    ? (mime.includes("png") ? "image/png" : mime.includes("webp") ? "image/webp" : "image/jpeg")
    : (mime.includes("quicktime") ? "video/quicktime" : mime.includes("webm") ? "video/webm" : "video/mp4");
  const path = `${businessId}/${crypto.randomUUID()}.${ext}`;

  const { error: uploadError } = await db.storage.from("creatives").upload(path, bytes, {
    contentType: storageMime,
    cacheControl: "3600",
    upsert: false,
  });
  if (uploadError) return false;

  const { error: insertError } = await db.from("uploaded_creatives").insert({
    business_id: businessId,
    uploaded_by: userId,
    storage_path: path,
    file_name: `${platform}-${metaId}.${ext}`.slice(0, 200),
    mime_type: storageMime,
    media_type: mediaType,
    file_size_bytes: bytes.length,
    source_platform: platform,
    source_meta_id: metaId,
    source_url: sourceUrl ?? null,
    source_caption: caption?.slice(0, 4000) ?? null,
  });
  if (insertError) {
    await db.storage.from("creatives").remove([path]);
    if (!String(insertError.message).includes("duplicate")) console.warn("profile media insert failed", insertError.message);
    return false;
  }
  return true;
}
