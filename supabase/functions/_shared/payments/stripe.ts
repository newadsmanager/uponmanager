// Stripe Checkout (one-time payment per subscription period).
// Secrets: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
// Requires a Stripe account for a business registered in a Stripe-supported country.
import { env, http, type PaymentProvider, type StatusResult } from "./types.ts";

const API = "https://api.stripe.com/v1";
const auth = () => ({ Authorization: `Bearer ${env("STRIPE_SECRET_KEY")}` });

function form(data: Record<string, string | number>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) p.set(k, String(v));
  return p.toString();
}

export const stripe: PaymentProvider = {
  id: "stripe",
  currency: "USD",
  configured: () => env("STRIPE_SECRET_KEY").startsWith("sk_"),

  async createCheckout(order, ctx) {
    const session = await http<{ id: string; url: string; expires_at: number }>("stripe", `${API}/checkout/sessions`, {
      method: "POST",
      headers: { ...auth(), "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": order.id },
      body: form({
        mode: "payment",
        success_url: ctx.successUrl,
        cancel_url: ctx.cancelUrl,
        client_reference_id: order.id,
        locale: ctx.locale === "ar" ? "auto" : "en",
        ...(ctx.customerEmail ? { customer_email: ctx.customerEmail } : {}),
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": Math.round(order.amount * 100),
        "line_items[0][price_data][product_data][name]": ctx.description,
        "metadata[order_id]": order.id,
        "payment_intent_data[metadata][order_id]": order.id,
      }),
    });
    return { provider_ref: session.id, checkout_url: session.url, expires_at: new Date(session.expires_at * 1000).toISOString() };
  },

  async fetchStatus(order): Promise<StatusResult> {
    const s = await http<{ status: string; payment_status: string; payment_intent: string | null; amount_total: number; currency: string }>(
      "stripe", `${API}/checkout/sessions/${encodeURIComponent(order.provider_ref ?? "")}`, { headers: auth() });
    if (s.payment_status === "paid") {
      if (s.amount_total < Math.round(order.amount * 100) || s.currency !== "usd") return { status: "failed", raw: s };
      return { status: "paid", paymentId: s.payment_intent ?? order.provider_ref ?? undefined, raw: { session_status: s.status } };
    }
    if (s.status === "expired") return { status: "expired" };
    return { status: "pending" };
  },

  async cancel(order) {
    if (!order.provider_ref) return;
    await http("stripe", `${API}/checkout/sessions/${encodeURIComponent(order.provider_ref)}/expire`, { method: "POST", headers: auth() }).catch(() => {});
  },
};

/** Verifies the Stripe-Signature header (t=…,v1=…) with a 5-minute tolerance. */
export async function verifyStripeSignature(payload: string, header: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<boolean> {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const sigs = header.split(",").filter((kv) => kv.startsWith("v1=")).map((kv) => kv.slice(3));
  if (!t || !sigs.length || Math.abs(nowSec - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === expected.length && [...s].reduce((d, c, i) => d | (c.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}
