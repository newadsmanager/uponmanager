// billing-webhooks — payment notifications from every provider.
//   POST /functions/v1/billing-webhooks?provider=stripe|paypal|qicard|fib|zaincash
//
// Security model: a notification is only a hint. We never trust its body to mark an
// order paid — we look the order up by the provider's reference and re-check the
// status with the provider's API using our own credentials (confirm step).
// Stripe signatures and ZainCash JWTs are additionally verified.
// Deploy with verify_jwt = false.

import { serve } from "../_shared/http.ts";
import { adminClient, rateLimit } from "../_shared/supabase.ts";
import { env, type PaymentOrder, PROVIDERS, type ProviderId } from "../_shared/payments/index.ts";
import { verifyStripeSignature } from "../_shared/payments/stripe.ts";
import { verifyHs256 } from "../_shared/payments/iraq.ts";

const ok = (text = "ok", status = 200) => new Response(text, { status, headers: { "Content-Type": "text/plain" } });

// deno-lint-ignore no-explicit-any
const pick = (o: any, ...paths: string[]) => paths.map((p) => p.split(".").reduce((a, k) => a?.[k], o)).find((v) => v != null);

serve("billing-webhooks", async (req) => {
  if (req.method !== "POST") return ok("method not allowed", 405);
  const provider = new URL(req.url).searchParams.get("provider") as ProviderId | null;
  if (!provider || !["stripe", "paypal", "qicard", "fib", "zaincash"].includes(provider)) return ok("unknown provider", 400);
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "unknown";
  await rateLimit(`billing-webhook:${provider}:${ip}`, 120, 60).catch(() => {});

  const raw = await req.text();
  if (raw.length > 256_000) return ok("too large", 413);
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { /* some providers may post form data */ }

  let refs: string[] = [];
  switch (provider) {
    case "stripe": {
      const valid = await verifyStripeSignature(raw, req.headers.get("stripe-signature") ?? "", env("STRIPE_WEBHOOK_SECRET"));
      if (!valid) return ok("invalid signature", 400);
      if (!String(body.type ?? "").startsWith("checkout.session.")) return ok("ignored");
      refs = [body.data?.object?.id];
      break;
    }
    case "paypal":
      refs = [pick(body, "resource.supplementary_data.related_ids.order_id", "resource.id")];
      break;
    case "qicard":
      refs = [body.paymentId];
      break;
    case "fib":
      refs = [body.id];
      break;
    case "zaincash": {
      const claims = await verifyHs256(String(body.webhook_token ?? ""), env("ZAINCASH_API_KEY"));
      if (!claims) return ok("invalid token", 401);
      refs = [pick(claims, "transactionId", "data.transactionId", "transactionDetails.transactionId", "id")];
      break;
    }
  }
  refs = refs.filter((r): r is string => typeof r === "string" && r.length > 0 && r.length < 200);
  if (!refs.length) return ok("no reference");

  const db = adminClient();
  const { data: orders } = await db.from("payment_orders").select("*").eq("provider", provider).in("provider_ref", refs).limit(5);
  for (const order of orders ?? []) {
    if (order.status !== "pending") continue;
    try {
      const s = await PROVIDERS[provider].fetchStatus(order as PaymentOrder);
      if (s.status === "paid") {
        await db.rpc("activate_order", { p_order_id: order.id, p_provider_payment_id: s.paymentId ?? order.provider_ref, p_raw: { via: "webhook" } });
      } else if (s.status !== "pending") {
        await db.from("payment_orders").update({ status: s.status }).eq("id", order.id).eq("status", "pending");
      }
    } catch (err) {
      console.error("webhook confirm failed", provider, order.id, (err as Error).message);
      return ok("retry later", 500); // provider will retry
    }
  }
  return ok();
});
