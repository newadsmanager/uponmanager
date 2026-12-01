// PayPal Orders API v2 (create → buyer approves → server captures).
// Secrets: PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET, PAYPAL_ENV (sandbox | live)
// Requires a PayPal business account in a PayPal-supported country.
import { env, http, moneyString, type PaymentProvider, type StatusResult } from "./types.ts";

const base = () => (env("PAYPAL_ENV") === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com");

let cached: { token: string; until: number } | null = null;
async function token(): Promise<string> {
  if (cached && cached.until > Date.now()) return cached.token;
  const r = await http<{ access_token: string; expires_in: number }>("paypal", `${base()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${env("PAYPAL_CLIENT_ID")}:${env("PAYPAL_CLIENT_SECRET")}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  cached = { token: r.access_token, until: Date.now() + (r.expires_in - 60) * 1000 };
  return r.access_token;
}

interface PayPalOrder {
  id: string;
  status: string;
  links?: { rel: string; href: string }[];
  purchase_units?: { amount?: { value: string; currency_code: string }; payments?: { captures?: { id: string; status: string; amount: { value: string; currency_code: string } }[] } }[];
}

export const paypal: PaymentProvider = {
  id: "paypal",
  currency: "USD",
  configured: () => Boolean(env("PAYPAL_CLIENT_ID") && env("PAYPAL_CLIENT_SECRET")),

  async createCheckout(order, ctx) {
    const o = await http<PayPalOrder>("paypal", `${base()}/v2/checkout/orders`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", "PayPal-Request-Id": order.id },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: order.id,
          custom_id: order.id,
          description: ctx.description.slice(0, 127),
          amount: { currency_code: "USD", value: moneyString(order.amount, "USD") },
        }],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: "AI Ads Manager",
              user_action: "PAY_NOW",
              shipping_preference: "NO_SHIPPING",
              locale: ctx.locale === "ar" ? "ar-EG" : "en-US",
              return_url: ctx.successUrl,
              cancel_url: ctx.cancelUrl,
            },
          },
        },
      }),
    });
    const approve = o.links?.find((l) => l.rel === "payer-action" || l.rel === "approve")?.href;
    return { provider_ref: o.id, checkout_url: approve ?? null };
  },

  async fetchStatus(order): Promise<StatusResult> {
    const id = encodeURIComponent(order.provider_ref ?? "");
    const headers = { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
    let o = await http<PayPalOrder>("paypal", `${base()}/v2/checkout/orders/${id}`, { headers });
    if (o.status === "APPROVED") {
      // Buyer approved → capture the money (idempotent with PayPal-Request-Id).
      o = await http<PayPalOrder>("paypal", `${base()}/v2/checkout/orders/${id}/capture`, {
        method: "POST", headers: { ...headers, "PayPal-Request-Id": `capture-${order.id}` }, body: "{}",
      });
    }
    if (o.status === "COMPLETED") {
      const cap = o.purchase_units?.[0]?.payments?.captures?.[0];
      if (!cap || cap.status !== "COMPLETED") return { status: "pending" };
      if (Number(cap.amount.value) < order.amount || cap.amount.currency_code !== "USD") return { status: "failed", raw: cap };
      return { status: "paid", paymentId: cap.id };
    }
    if (o.status === "VOIDED") return { status: "canceled" };
    return { status: "pending" };
  },
};
