// admin — privileged platform actions (platform administrators only).
//
//   POST { action: "suspend", user_id, suspended }                 → blocks / unblocks sign-in
//   POST { action: "set_admin", user_id, admin }                   → grant / revoke platform admin
//   POST { action: "set_subscription", business_id, plan, status, period_end? }
//   POST { action: "confirm_order", order_id }                      → bank transfer received → activate
//   POST { action: "reject_order", order_id }
//
// Reads (users, campaigns, audit logs, settings) go straight through RLS admin policies.

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, rateLimit, requireUser } from "../_shared/supabase.ts";

const PLANS = ["trial", "starter", "professional", "business", "agency"];
const STATUSES = ["trialing", "active", "past_due", "canceled", "expired"];

function uuid(v: unknown, name: string): string {
  if (typeof v !== "string" || !UUID_RE.test(v)) throw new HttpError(400, `Invalid ${name}`, "validation_error");
  return v;
}

serve("admin", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const { user, isAdmin } = await requireUser(req);
  if (!isAdmin) throw new HttpError(403, "Administrators only", "forbidden");
  await rateLimit(`admin:${user.id}`, 60, 300);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 30 });
  const db = adminClient();
  const log = (a: string, entityType: string, entityId: string, metadata: Record<string, unknown> = {}) =>
    audit({ actorId: user.id, actorType: "admin", action: a, entityType, entityId, metadata, req });

  switch (action) {
    case "suspend": {
      const target = uuid(body.user_id, "user_id");
      if (target === user.id) throw new HttpError(409, "You cannot suspend yourself", "self_action");
      const suspended = body.suspended === true;
      const { error } = await db.from("profiles").update({ is_suspended: suspended }).eq("id", target);
      if (error) throw error;
      // Ban in Supabase Auth too, so existing refresh tokens stop working.
      await db.auth.admin.updateUserById(target, { ban_duration: suspended ? "876000h" : "none" });
      await log(suspended ? "admin.user_suspended" : "admin.user_unsuspended", "user", target);
      return json(req, { ok: true });
    }
    case "set_admin": {
      const target = uuid(body.user_id, "user_id");
      if (target === user.id && body.admin !== true) throw new HttpError(409, "You cannot remove your own admin role", "self_action");
      if (body.admin === true) {
        await db.from("user_roles").upsert({ user_id: target, role: "admin" }, { onConflict: "user_id,role", ignoreDuplicates: true });
      } else {
        await db.from("user_roles").delete().eq("user_id", target).eq("role", "admin");
      }
      await log(body.admin === true ? "admin.role_granted" : "admin.role_revoked", "user", target);
      return json(req, { ok: true });
    }
    case "set_subscription": {
      const businessId = uuid(body.business_id, "business_id");
      const plan = String(body.plan ?? "");
      const status = String(body.status ?? "");
      if (!PLANS.includes(plan) || !STATUSES.includes(status)) throw new HttpError(400, "Invalid plan or status", "validation_error");
      const patch: Record<string, unknown> = { plan, status };
      if (body.period_end) {
        const end = new Date(String(body.period_end));
        if (isNaN(end.getTime())) throw new HttpError(400, "Invalid date", "validation_error");
        if (status === "trialing") patch.trial_ends_at = end.toISOString();
        else { patch.current_period_end = end.toISOString(); patch.current_period_start = new Date().toISOString(); }
      }
      const { data: before } = await db.from("subscriptions").select("plan, status, current_period_end, trial_ends_at").eq("business_id", businessId).maybeSingle();
      const { error } = await db.from("subscriptions").upsert({ business_id: businessId, ...patch, provider: "manual" }, { onConflict: "business_id" });
      if (error) throw error;
      await log("admin.subscription_changed", "business", businessId, { before, after: patch });
      return json(req, { ok: true });
    }
    case "confirm_order":
    case "reject_order": {
      const orderId = uuid(body.order_id, "order_id");
      const { data: order } = await db.from("payment_orders").select("id, status, provider").eq("id", orderId).maybeSingle();
      if (!order) throw new HttpError(404, "Order not found", "not_found");
      if (action === "confirm_order") {
        if (!["awaiting_confirmation", "pending", "expired"].includes(order.status)) throw new HttpError(409, "Order is not awaiting confirmation", "invalid_state");
        const ref = typeof body.reference === "string" ? body.reference.slice(0, 100) : `manual-${orderId}`;
        const { error } = await db.rpc("activate_order", { p_order_id: orderId, p_provider_payment_id: ref, p_raw: { confirmed_by: user.id } });
        if (error) throw error;
      } else {
        await db.from("payment_orders").update({ status: "failed", provider_data: { rejected_by: user.id } }).eq("id", orderId);
      }
      await log(`admin.${action}`, "payment_order", orderId);
      return json(req, { ok: true });
    }
  }
  throw new HttpError(400, "Unknown action", "validation_error");
});
