// Supabase clients for Edge Functions.
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are injected
// automatically by Supabase into every Edge Function. Never ship them to the browser
// (except the anon/publishable key, which is designed to be public).

import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";
import { HttpError, UUID_RE } from "./http.ts";

let admin: SupabaseClient | null = null;

/** Service-role client: bypasses RLS. Use only after authorizing the caller yourself. */
export function adminClient(): SupabaseClient {
  if (!admin) {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new Error("Supabase environment is not configured");
    admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return admin;
}

export interface AuthContext {
  user: User;
  isAdmin: boolean;
}

/** Validates the caller's Supabase JWT and returns the user. */
export async function requireUser(req: Request): Promise<AuthContext> {
  const header = req.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) throw new HttpError(401, "Sign in required", "unauthorized");

  const db = adminClient();
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "Your session has expired. Please sign in again.", "unauthorized");

  const [{ data: profile }, { data: roles }] = await Promise.all([
    db.from("profiles").select("is_suspended").eq("id", data.user.id).maybeSingle(),
    db.from("user_roles").select("role").eq("user_id", data.user.id),
  ]);
  if (profile?.is_suspended) throw new HttpError(403, "This account is suspended", "account_suspended");

  const isAdmin = (roles ?? []).some((r) => r.role === "admin" || r.role === "super_admin");
  return { user: data.user, isAdmin };
}

export type Role = "owner" | "admin" | "editor" | "viewer";
const RANK: Record<Role, number> = { owner: 4, admin: 3, editor: 2, viewer: 1 };

export interface Business {
  id: string;
  owner_id: string;
  name: string;
  default_currency: string;
  role: Role;
}

/**
 * Returns a business the caller is a member of, checking their team role.
 * With businessId it must be one of the caller's businesses; without it the
 * business they own is used (or their first membership).
 */
export async function requireBusiness(userId: string, businessId?: unknown, minRole: Role = "viewer"): Promise<Business> {
  const db = adminClient();
  let query = db.from("business_members")
    .select("role, created_at, businesses!inner(id, owner_id, name, default_currency)")
    .eq("user_id", userId);
  if (businessId !== undefined && businessId !== null && businessId !== "") {
    if (typeof businessId !== "string" || !UUID_RE.test(businessId)) {
      throw new HttpError(400, "Invalid business_id", "validation_error");
    }
    query = query.eq("business_id", businessId);
  }
  const { data, error } = await query.order("created_at", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as unknown as { role: Role; businesses: Omit<Business, "role"> }[];
  const row = rows.find((r) => r.role === "owner") ?? rows[0];
  if (!row) throw new HttpError(404, "Business not found", "not_found");
  if (RANK[row.role] < RANK[minRole]) throw new HttpError(403, "Your team role does not allow this action", "forbidden_role");
  return { ...row.businesses, role: row.role };
}

/** Trial or paid subscription must be current for AI and publishing features. */
export async function requireActiveSubscription(businessId: string): Promise<void> {
  const { data } = await adminClient().from("subscriptions").select("status, trial_ends_at, current_period_end")
    .eq("business_id", businessId).maybeSingle();
  const now = Date.now();
  const ok = data && (
    (data.status === "trialing" && (!data.trial_ends_at || new Date(data.trial_ends_at).getTime() > now))
    || (data.status === "active" && (!data.current_period_end || new Date(data.current_period_end).getTime() > now))
    || data.status === "past_due"
  );
  if (!ok) throw new HttpError(402, "Subscription inactive", "subscription_inactive");
}

/** Fixed-window rate limit backed by Postgres. Throws 429 when exceeded. */
export async function rateLimit(bucket: string, limit: number, windowSeconds: number): Promise<void> {
  const { data, error } = await adminClient().rpc("hit_rate_limit", {
    p_bucket: bucket,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error("rate limit check failed", error.message);
    return; // fail open on limiter outage, never block on infrastructure errors
  }
  if (data === false) throw new HttpError(429, "Too many requests. Please wait and try again.", "rate_limited");
}

export async function audit(entry: {
  actorId?: string | null;
  actorType?: "user" | "system" | "ai" | "admin";
  businessId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
  req?: Request;
}): Promise<void> {
  const { error } = await adminClient().from("audit_logs").insert({
    actor_id: entry.actorId ?? null,
    actor_type: entry.actorType ?? "user",
    business_id: entry.businessId ?? null,
    action: entry.action,
    entity_type: entry.entityType ?? null,
    entity_id: entry.entityId ?? null,
    metadata: entry.metadata ?? {},
    ip_address: entry.req?.headers.get("cf-connecting-ip") ?? entry.req?.headers.get("x-forwarded-for") ?? null,
    user_agent: entry.req?.headers.get("user-agent")?.slice(0, 300) ?? null,
  });
  if (error) console.error("audit insert failed", error.message);
}

type Localized = { en: string; ar: string };

/** Inserts a notification in the user's preferred language (profiles.locale). */
export async function notify(userId: string, businessId: string | null, n: {
  type: "info" | "success" | "warning" | "error";
  title: Localized;
  body?: Localized;
  link?: string;
}): Promise<void> {
  const db = adminClient();
  const { data: profile } = await db.from("profiles").select("locale").eq("id", userId).maybeSingle();
  const lang: keyof Localized = profile?.locale === "ar" ? "ar" : "en";
  const { error } = await db.from("notifications").insert({
    user_id: userId,
    business_id: businessId,
    type: n.type,
    title: n.title[lang],
    body: n.body ? n.body[lang] : null,
    link: n.link ?? null,
  });
  if (error) console.error("notification insert failed", error.message);
}
