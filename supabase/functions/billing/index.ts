// billing — subscription checkout with any enabled payment provider.
//
//   POST { action: "options" }                          (any member) → plans, prices, available providers
//   POST { action: "checkout", plan, period, provider }  (owner)      → order (+ checkout_url / FIB QR / bank reference)
//   POST { action: "status", order_id }                  (owner/admin)→ re-checks with the provider; activates when paid
//   POST { action: "cancel", order_id }                  (owner)
//   POST { action: "simulate_pay", order_id }            (owner, only when BILLING_SIMULATION=true)
//
// Plans are prepaid periods (1 or 12 months). Renewing the same plan extends the end date.
// Activation is done by the database function activate_order (atomic + idempotent).

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, rateLimit, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { describeOrder, env, type PaymentOrder, PROVIDER_IDS, PROVIDERS, priceFor, type ProviderId } from "../_shared/payments/index.ts";

const PAID_PLANS = ["starter", "professional", "business", "agency"];

function appUrl(path: string) {
  const base = (Deno.env.get("APP_URL") ?? "").replace(/\/$/, "");
  if (!base) throw new Error("APP_URL secret is not set");
  return `${base}${path}`;
}

async function settings() {
  const { data } = await adminClient().from("system_settings").select("key, value").in("key", ["plan_limits", "billing"]);
  const map = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
  return {
    plans: (map.plan_limits ?? {}) as Record<string, { label?: string; price_usd?: number; price_iqd?: number }>,
    billing: (map.billing ?? {}) as { providers?: Record<string, boolean>; yearly_months_charged?: number; bank_transfer?: Record<string, string> },
  };
}

function availableProviders(billing: { providers?: Record<string, boolean> }): ProviderId[] {
  const simulation = env("BILLING_SIMULATION").toLowerCase() === "true";
  return PROVIDER_IDS.filter((id) => {
    if (id === "simulated") return simulation;
    return billing.providers?.[id] !== false && PROVIDERS[id].configured();
  });
}

serve("billing", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const { user } = await requireUser(req);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 20 });

  if (action === "options") {
    await requireBusiness(user.id, body.business_id, "viewer");
    const { plans, billing } = await settings();
    return json(req, {
      providers: availableProviders(billing).map((id) => ({ id, currency: PROVIDERS[id].currency })),
      plans: PAID_PLANS.map((p) => ({ id: p, ...plans[p] })),
      yearly_months_charged: billing.yearly_months_charged ?? 10,
      simulation: env("BILLING_SIMULATION").toLowerCase() === "true",
    });
  }

  if (action === "checkout") {
    const business = await requireBusiness(user.id, body.business_id, "owner");
    await rateLimit(`checkout:${user.id}`, 8, 600);
    const plan = requireString(body.plan, "plan", { max: 20 });
    const period = body.period === "yearly" ? "yearly" : "monthly";
    const provider = requireString(body.provider, "provider", { max: 20 }) as ProviderId;
    if (!PAID_PLANS.includes(plan)) throw new HttpError(400, "Unknown plan", "validation_error");

    const { plans, billing } = await settings();
    if (!availableProviders(billing).includes(provider)) throw new HttpError(400, "Payment method not available", "provider_unavailable");
    const adapter = PROVIDERS[provider];
    const amount = priceFor(plans[plan] ?? {}, period, adapter.currency, billing.yearly_months_charged ?? 10);
    if (!amount) throw new HttpError(400, "This plan has no price for that currency", "price_missing");

    const db = adminClient();
    const { data: profile } = await db.from("profiles").select("locale").eq("id", user.id).maybeSingle();
    const locale = profile?.locale === "ar" ? "ar" : "en";
    const { data: order, error } = await db.from("payment_orders").insert({
      business_id: business.id, user_id: user.id, plan, period, provider, amount, currency: adapter.currency,
    }).select("*").single();
    if (error) throw error;

    try {
      const back = appUrl(`/dashboard/billing.html?order=${order.id}`);
      const result = await adapter.createCheckout(order as PaymentOrder, {
        successUrl: `${back}&return=success`,
        cancelUrl: `${back}&return=cancel`,
        notifyUrl: `${Deno.env.get("SUPABASE_URL")}/functions/v1/billing-webhooks?provider=${provider}`,
        locale,
        customerEmail: user.email ?? undefined,
        description: describeOrder(order, plans[plan]?.label),
      });
      const providerData = { ...(result.provider_data ?? {}) };
      if (provider === "bank_transfer") providerData.instructions = billing.bank_transfer ?? {};
      const { data: updated, error: upErr } = await db.from("payment_orders").update({
        provider_ref: result.provider_ref, checkout_url: result.checkout_url ?? null,
        provider_data: providerData, status: result.status ?? "pending", expires_at: result.expires_at ?? null,
      }).eq("id", order.id).select("*").single();
      if (upErr) throw upErr;
      await audit({ actorId: user.id, businessId: business.id, action: "billing.checkout_started", entityType: "payment_order", entityId: order.id, req, metadata: { plan, period, provider, amount } });
      return json(req, { order: publicOrder(updated) });
    } catch (err) {
      await db.from("payment_orders").update({ status: "failed", provider_data: { error: String((err as Error).message).slice(0, 300) } }).eq("id", order.id);
      console.error("checkout failed", provider, (err as Error).message);
      throw new HttpError(502, "The payment provider could not start the payment. Try another method.", "provider_error");
    }
  }

  // ---- order-specific actions ----
  if (typeof body.order_id !== "string" || !UUID_RE.test(body.order_id)) throw new HttpError(400, "Invalid order_id", "validation_error");
  const db = adminClient();
  const { data: order } = await db.from("payment_orders").select("*").eq("id", body.order_id).maybeSingle();
  if (!order) throw new HttpError(404, "Order not found", "not_found");
  await requireBusiness(user.id, order.business_id, action === "status" ? "admin" : "owner");

  if (action === "status") {
    await rateLimit(`order-status:${user.id}`, 30, 60);
    const refreshed = await confirmOrder(order as PaymentOrder);
    return json(req, { order: publicOrder(refreshed) });
  }
  if (action === "cancel") {
    if (!["pending", "awaiting_confirmation"].includes(order.status)) throw new HttpError(409, "Order cannot be canceled", "invalid_state");
    await PROVIDERS[order.provider as ProviderId].cancel?.(order as PaymentOrder);
    const { data } = await db.from("payment_orders").update({ status: "canceled" }).eq("id", order.id).select("*").single();
    return json(req, { order: publicOrder(data) });
  }
  if (action === "simulate_pay") {
    if (env("BILLING_SIMULATION").toLowerCase() !== "true" || order.provider !== "simulated") throw new HttpError(403, "Simulation disabled", "forbidden");
    await db.rpc("activate_order", { p_order_id: order.id, p_provider_payment_id: `sim_pay_${order.id}`, p_raw: { simulated: true } });
    const { data } = await db.from("payment_orders").select("*").eq("id", order.id).single();
    return json(req, { order: publicOrder(data) });
  }
  throw new HttpError(400, "Unknown action", "validation_error");
});

/** Asks the provider for the real status; activates the subscription when paid. Shared with webhooks. */
export async function confirmOrder(order: PaymentOrder) {
  const db = adminClient();
  if (order.status === "pending" && order.provider_ref) {
    const s = await PROVIDERS[order.provider].fetchStatus(order);
    if (s.status === "paid") {
      await db.rpc("activate_order", { p_order_id: order.id, p_provider_payment_id: s.paymentId ?? order.provider_ref, p_raw: { confirmed_at: new Date().toISOString() } });
    } else if (s.status !== "pending") {
      await db.from("payment_orders").update({ status: s.status }).eq("id", order.id).eq("status", "pending");
    }
  }
  const { data } = await db.from("payment_orders").select("*").eq("id", order.id).single();
  return data;
}

// deno-lint-ignore no-explicit-any
function publicOrder(o: any) {
  return {
    id: o.id, plan: o.plan, period: o.period, provider: o.provider, amount: Number(o.amount), currency: o.currency,
    status: o.status, checkout_url: o.checkout_url, provider_data: o.provider_data, expires_at: o.expires_at,
    paid_at: o.paid_at, created_at: o.created_at, provider_ref: o.provider === "bank_transfer" ? o.provider_ref : undefined,
  };
}
