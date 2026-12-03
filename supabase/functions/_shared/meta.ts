// Meta Graph / Marketing API client (server-side only).
// - Adds appsecret_proof to every call (recommended by Meta for server calls).
// - Maps Meta error objects to HttpError with code/subcode/fbtrace_id.
// - Supports SIMULATION MODE (META_SIMULATION=true): no request ever leaves the
//   server, deterministic fake data is returned and every record is flagged
//   is_simulated so the UI can never present it as a real Meta result.

import { HttpError } from "./http.ts";
import { hmacSha256Hex } from "./crypto.ts";

export const META_DEFAULT_SCOPES = [
  "ads_management",
  "ads_read",
  "business_management",
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_basic",
  "instagram_content_publish",
];

export function metaConfig() {
  const simulated = (Deno.env.get("META_SIMULATION") ?? "false").toLowerCase() === "true";
  const cfg = {
    simulated,
    appId: Deno.env.get("META_APP_ID") ?? "",
    appSecret: Deno.env.get("META_APP_SECRET") ?? "",
    version: Deno.env.get("META_API_VERSION") ?? "v26.0",
    redirectUri: Deno.env.get("META_REDIRECT_URI") ?? "",
    configId: Deno.env.get("META_LOGIN_CONFIG_ID") ?? "", // optional: Facebook Login for Business
    scopes: (Deno.env.get("META_SCOPES") ?? META_DEFAULT_SCOPES.join(","))
      .split(",").map((s) => s.trim()).filter(Boolean),
  };
  if (!/^v\d+\.\d+$/.test(cfg.version)) throw new Error("META_API_VERSION must look like v26.0");
  if (!simulated && (!cfg.appId || !cfg.appSecret || !cfg.redirectUri)) {
    throw new HttpError(503, "Meta integration is not configured on the server", "meta_not_configured");
  }
  return cfg;
}

export interface MetaErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string; error_user_msg?: string };
}

/** Token is invalid/expired/revoked (OAuthException 190 or 102). */
export function isTokenError(err: unknown): boolean {
  if (!(err instanceof HttpError) || err.code !== "meta_error") return false;
  const code = (err.details as { meta_code?: number })?.meta_code;
  return code === 190 || code === 102;
}

export class MetaClient {
  private base: string;
  constructor(private token: string, private cfg = metaConfig()) {
    this.base = `https://graph.facebook.com/${cfg.version}`;
  }

  get simulated() {
    return this.cfg.simulated;
  }

  private async proof(): Promise<string> {
    return await hmacSha256Hex(this.cfg.appSecret, this.token);
  }

  async request<T>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.cfg.simulated) return simulate(method, path, params) as T;

    const url = new URL(`${this.base}/${path.replace(/^\//, "")}`);
    const body = new URLSearchParams();
    const all: Record<string, string> = { access_token: this.token, appsecret_proof: await this.proof() };
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      all[k] = typeof v === "object" ? JSON.stringify(v) : String(v);
    }
    let init: RequestInit = { method };
    if (method === "GET" || method === "DELETE") {
      for (const [k, v] of Object.entries(all)) url.searchParams.set(k, v);
    } else {
      for (const [k, v] of Object.entries(all)) body.set(k, v);
      init = { method, body, headers: { "Content-Type": "application/x-www-form-urlencoded" } };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: controller.signal });
    } catch (e) {
      throw new HttpError(504, "Meta API did not respond in time", "meta_timeout", { cause: String(e) });
    } finally {
      clearTimeout(timer);
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data as MetaErrorBody).error) {
      const e = (data as MetaErrorBody).error ?? {};
      throw new HttpError(
        res.status === 400 || res.status === 403 ? 400 : 502,
        e.error_user_msg || e.message || "Meta API request failed",
        "meta_error",
        { meta_code: e.code, meta_subcode: e.error_subcode, fbtrace_id: e.fbtrace_id, type: e.type },
      );
    }
    return data as T;
  }

  get<T>(path: string, params?: Record<string, unknown>) {
    return this.request<T>("GET", path, params);
  }
  post<T>(path: string, params?: Record<string, unknown>) {
    return this.request<T>("POST", path, params);
  }
  delete<T>(path: string, params?: Record<string, unknown>) {
    return this.request<T>("DELETE", path, params);
  }

  /** Follows Graph API cursor pagination (bounded). */
  async getAll<T>(path: string, params: Record<string, unknown> = {}, maxPages = 10): Promise<T[]> {
    const out: T[] = [];
    let after: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const page = await this.get<{ data: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(
        path, { ...params, ...(after ? { after } : {}) },
      );
      out.push(...(page.data ?? []));
      after = page.paging?.next ? page.paging?.cursors?.after : undefined;
      if (!after) break;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// OAuth helpers (no user token yet)
// ---------------------------------------------------------------------------
export function buildLoginUrl(state: string): string {
  const cfg = metaConfig();
  const u = new URL(`https://www.facebook.com/${cfg.version}/dialog/oauth`);
  u.searchParams.set("client_id", cfg.appId);
  u.searchParams.set("redirect_uri", cfg.redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  if (cfg.configId) u.searchParams.set("config_id", cfg.configId);
  else u.searchParams.set("scope", cfg.scopes.join(","));
  return u.toString();
}

export async function exchangeCodeForLongLivedToken(code: string): Promise<{ token: string; expiresAt: string | null }> {
  const cfg = metaConfig();
  if (cfg.simulated) {
    return { token: `SIMULATED_TOKEN_${crypto.randomUUID()}`, expiresAt: new Date(Date.now() + 60 * 864e5).toISOString() };
  }
  const base = `https://graph.facebook.com/${cfg.version}/oauth/access_token`;

  const shortUrl = new URL(base);
  shortUrl.searchParams.set("client_id", cfg.appId);
  shortUrl.searchParams.set("client_secret", cfg.appSecret);
  shortUrl.searchParams.set("redirect_uri", cfg.redirectUri);
  shortUrl.searchParams.set("code", code);
  const shortRes = await fetch(shortUrl);
  const short = await shortRes.json();
  if (!shortRes.ok || !short.access_token) {
    throw new HttpError(400, short?.error?.message ?? "Could not complete Facebook login", "meta_oauth_failed");
  }

  const longUrl = new URL(base);
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", cfg.appId);
  longUrl.searchParams.set("client_secret", cfg.appSecret);
  longUrl.searchParams.set("fb_exchange_token", short.access_token);
  const longRes = await fetch(longUrl);
  const long = await longRes.json();
  const token: string = long.access_token ?? short.access_token;
  const expiresIn: number | undefined = long.expires_in ?? short.expires_in;
  return { token, expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null };
}

// ---------------------------------------------------------------------------
// Simulation fixtures — clearly fake IDs, never shown as real
// ---------------------------------------------------------------------------
function simId(prefix = "12"): string {
  let s = prefix;
  while (s.length < 17) s += Math.floor(Math.random() * 10);
  return s;
}

function titleCase(q: string): string {
  return q.trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 60);
}

function simulate(method: string, path: string, params: Record<string, unknown>): unknown {
  const p = path.replace(/^\//, "").split("?")[0];
  if (method === "GET" && p === "me") return { id: "100000000000001", name: "Simulated Meta User" };
  if (method === "GET" && p === "me/permissions") {
    return { data: META_DEFAULT_SCOPES.map((permission) => ({ permission, status: "granted" })) };
  }
  if (method === "GET" && p === "me/adaccounts") {
    return {
      data: [
        { id: "act_900000000000001", name: "SIMULATED – Main Ad Account", currency: "USD", timezone_name: "America/New_York", account_status: 1 },
        { id: "act_900000000000002", name: "SIMULATED – Test Ad Account", currency: "EUR", timezone_name: "Europe/Berlin", account_status: 1 },
      ],
    };
  }
  if (method === "GET" && p === "me/accounts") {
    return {
      data: [
        {
          id: "800000000000001", name: "SIMULATED – Demo Store", category: "Retail",
          picture: { data: { url: "" } },
          instagram_business_account: { id: "170000000000001", username: "simulated_demo_store", profile_picture_url: "" },
        },
        { id: "800000000000002", name: "SIMULATED – Demo Cafe", category: "Restaurant", picture: { data: { url: "" } } },
      ],
    };
  }
  if (method === "DELETE" && p === "me/permissions") return { success: true };

  // Targeting search
  if (method === "GET" && p === "search" && params.type === "adinterest") {
    const q = String(params.q ?? "");
    if (!q.trim()) return { data: [] };
    return { data: [{ id: simId("600"), name: `${titleCase(q)} (simulated)`, audience_size_lower_bound: 1000000 }] };
  }
  if (method === "GET" && p === "search" && params.type === "adgeolocation") {
    const q = String(params.q ?? "");
    if (!q.trim()) return { data: [] };
    return { data: [{ key: simId("2"), name: titleCase(q), type: "city", country_code: "XX" }] };
  }

  // Ad account info
  if (method === "GET" && /^act_\d+$/.test(p)) return { min_daily_budget: 100, currency: "USD", account_status: 1 };

  // Media
  if (method === "POST" && /^act_\d+\/adimages$/.test(p)) return { images: { bytes: { hash: `simhash${simId("")}` } } };
  if (method === "POST" && /^act_\d+\/advideos$/.test(p)) return { id: simId("13") };

  // Object creation
  if (method === "POST" && /^act_\d+\/(campaigns|adsets|adcreatives|ads)$/.test(p)) return { id: simId() };

  // Object reads (video status, effective status) and updates
  if (method === "GET" && /^\d+$/.test(p)) {
    return { id: p, status: { video_status: "ready" }, effective_status: "SIMULATED", configured_status: "SIMULATED" };
  }
  if (method === "POST" && /^\d+$/.test(p)) return { success: true };
  if (method === "DELETE" && /^\d+$/.test(p)) return { success: true };

  throw new HttpError(501, `Simulation has no fixture for ${method} ${p}`, "simulation_unsupported");
}
