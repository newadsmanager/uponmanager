// meta-oauth — Facebook Login for the customer's ad accounts.
//
//   POST { action: "start", business_id? }        (auth) → { url, simulated }
//   GET  ?code=...&state=...                        Meta redirects here → 302 to APP_URL
//   POST { action: "disconnect", connection_id }   (auth) → { ok: true }
//
// Deploy with verify_jwt = false (Meta's redirect carries no Supabase JWT);
// POST actions authenticate the caller explicitly with requireUser().

import { HttpError, json, readJson, redirect, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, notify, rateLimit, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { decryptSecret, encryptSecret, randomToken } from "../_shared/crypto.ts";
import { buildLoginUrl, exchangeCodeForLongLivedToken, MetaClient, metaConfig } from "../_shared/meta.ts";

const STATE_TTL_MINUTES = 10;

function appUrl(path: string): string {
  const base = (Deno.env.get("APP_URL") ?? "").replace(/\/$/, "");
  if (base) {
    const localPreview = /127\.0\.0\.1:5500|localhost:5500/.test(base);
    return `${base}${localPreview ? path.replace(/^\/dashboard\//, "/public/dashboard/") : path}`;
  }
  return `http://127.0.0.1:5500/public${path}`;
}

function backToApp(params: Record<string, string>): Response {
  const qs = new URLSearchParams(params).toString();
  return redirect(appUrl(`/dashboard/connected-accounts.html?${qs}`));
}

serve("meta-oauth", async (req) => {
  if (req.method === "GET") return await handleCallback(req);
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");

  const { user } = await requireUser(req);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 20 });
  const business = await requireBusiness(user.id, body.business_id, "admin");

  if (action === "start") return await start(req, user.id, business.id);
  if (action === "disconnect") return await disconnect(req, user.id, business.id, body.connection_id);
  throw new HttpError(400, "Unknown action", "validation_error");
});

async function start(req: Request, userId: string, businessId: string): Promise<Response> {
  await rateLimit(`oauth-start:${userId}`, 10, 600);
  const business = { id: businessId };
  const cfg = metaConfig();
  const state = randomToken(32);

  const { error } = await adminClient().from("oauth_states").insert({
    state,
    user_id: userId,
    business_id: business.id,
    expires_at: new Date(Date.now() + STATE_TTL_MINUTES * 60_000).toISOString(),
  });
  if (error) throw error;

  await audit({ actorId: userId, businessId: business.id, action: "meta.oauth_started", req, metadata: { simulated: cfg.simulated } });

  if (cfg.simulated) {
    // Skip Facebook entirely: send the browser straight to our own callback.
    const self = `${Deno.env.get("SUPABASE_URL")}/functions/v1/meta-oauth`;
    return json(req, { url: `${self}?code=SIMULATED&state=${state}`, simulated: true });
  }
  return json(req, { url: buildLoginUrl(state), simulated: false });
}

async function handleCallback(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const metaError = url.searchParams.get("error_reason") || url.searchParams.get("error");

  if (!/^[0-9a-f]{64}$/.test(state)) return backToApp({ meta: "error", reason: "invalid_state" });

  const db = adminClient();
  // Atomically consume the state: only an unused, unexpired state is accepted once.
  const { data: row, error } = await db
    .from("oauth_states")
    .update({ used_at: new Date().toISOString() })
    .eq("state", state)
    .is("used_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("user_id, business_id")
    .maybeSingle();
  if (error) throw error;
  if (!row) return backToApp({ meta: "error", reason: "expired_state" });

  if (metaError) {
    await audit({ actorId: row.user_id, businessId: row.business_id, action: "meta.oauth_denied", req, metadata: { reason: metaError } });
    return backToApp({ meta: "error", reason: "permission_denied" });
  }
  if (!code || code.length > 2048) return backToApp({ meta: "error", reason: "missing_code" });

  try {
    const cfg = metaConfig();
    const { token, expiresAt } = await exchangeCodeForLongLivedToken(code);
    const meta = new MetaClient(token, cfg);
    const me = await meta.get<{ id: string; name?: string }>("me", { fields: "id,name" });
    const perms = await meta.get<{ data: { permission: string; status: string }[] }>("me/permissions");
    const granted = perms.data.filter((p) => p.status === "granted").map((p) => p.permission);

    const missing = ["ads_management", "ads_read"].filter((s) => !granted.includes(s));
    if (missing.length) {
      await audit({ actorId: row.user_id, businessId: row.business_id, action: "meta.oauth_missing_scopes", req, metadata: { missing } });
      return backToApp({ meta: "error", reason: "missing_permissions" });
    }

    const enc = await encryptSecret(token);
    const { data: conn, error: upErr } = await db
      .from("meta_connections")
      .upsert({
        business_id: row.business_id,
        user_id: row.user_id,
        meta_user_id: me.id,
        meta_user_name: me.name ?? null,
        access_token_encrypted: enc.ciphertext,
        token_iv: enc.iv,
        token_expires_at: expiresAt,
        scopes: granted,
        status: "active",
        is_simulated: cfg.simulated,
        last_error: null,
      }, { onConflict: "business_id,meta_user_id" })
      .select("id")
      .single();
    if (upErr) throw upErr;

    await audit({
      actorId: row.user_id, businessId: row.business_id, action: "meta.connected",
      entityType: "meta_connection", entityId: conn.id, req, metadata: { scopes: granted, simulated: cfg.simulated },
    });
    await notify(row.user_id, row.business_id, {
      type: "success",
      title: cfg.simulated
        ? { en: "Simulated Meta account connected", ar: "تم ربط حساب Meta تجريبي (محاكاة)" }
        : { en: "Facebook account connected", ar: "تم ربط حساب فيسبوك" },
      body: { en: "Sync your ad accounts and Pages to continue.", ar: "قم بمزامنة حساباتك الإعلانية وصفحاتك للمتابعة." },
      link: "/dashboard/connected-accounts.html",
    });
    return backToApp({ meta: "connected", connection: conn.id });
  } catch (err) {
    console.error("meta callback failed", err instanceof HttpError ? err.message : String(err));
    return backToApp({ meta: "error", reason: "exchange_failed" });
  }
}

async function disconnect(req: Request, userId: string, businessId: string, connectionId: unknown): Promise<Response> {
  if (typeof connectionId !== "string" || !UUID_RE.test(connectionId)) {
    throw new HttpError(400, "Invalid connection_id", "validation_error");
  }
  const db = adminClient();
  const { data: conn, error } = await db
    .from("meta_connections")
    .select("id, business_id, access_token_encrypted, token_iv, is_simulated")
    .eq("id", connectionId)
    .eq("business_id", businessId)
    .maybeSingle();
  if (error) throw error;
  if (!conn) throw new HttpError(404, "Connection not found", "not_found");

  const { count } = await db.from("campaigns")
    .select("id", { count: "exact", head: true })
    .eq("business_id", conn.business_id)
    .in("status", ["active", "publishing", "in_review"]);
  if ((count ?? 0) > 0) {
    throw new HttpError(409, "Pause your running campaigns before disconnecting this account.", "active_campaigns");
  }

  // Best effort: revoke the app's permissions on Meta's side.
  try {
    const token = await decryptSecret(conn.access_token_encrypted, conn.token_iv);
    await new MetaClient(token).delete("me/permissions");
  } catch (e) {
    console.warn("permission revoke failed (continuing)", String(e));
  }

  const { error: delErr } = await db.from("meta_connections").delete().eq("id", conn.id);
  if (delErr) {
    if (delErr.code === "23503") {
      throw new HttpError(409, "This account still has campaigns. Archive them first.", "has_campaigns");
    }
    throw delErr;
  }

  await audit({ actorId: userId, businessId: conn.business_id, action: "meta.disconnected", entityType: "meta_connection", entityId: conn.id, req });
  return json(req, { ok: true });
}
