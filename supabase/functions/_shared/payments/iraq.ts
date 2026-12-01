// Iraqi payment gateways — all charge in IQD.
//
// QiCard  (cards issued inside and outside Iraq; hosted 3-D Secure form)
//   Secrets: QICARD_BASE_URL (default sandbox), QICARD_USERNAME, QICARD_PASSWORD, QICARD_TERMINAL_ID
//   Docs: https://developers-gate.qi.iq/docs/api-endpoints/create-payment
// FIB – First Iraqi Bank (customer pays in the FIB app via QR code / app link)
//   Secrets: FIB_BASE_URL (default stage), FIB_CLIENT_ID, FIB_CLIENT_SECRET
//   Docs: https://fib.iq/developers/web-payment
// ZainCash (wallet; hosted redirect + OTP)
//   Secrets: ZAINCASH_BASE_URL (default UAT), ZAINCASH_CLIENT_ID, ZAINCASH_CLIENT_SECRET,
//            ZAINCASH_API_KEY (verifies callback JWTs), ZAINCASH_SERVICE_TYPE
//   Docs: https://docs.zaincash.iq/
//
// Production base URLs are issued by each provider during onboarding.

import { env, http, moneyString, type PaymentProvider, type StatusResult } from "./types.ts";

// ---------------------------------------------------------------------------
// QiCard
// ---------------------------------------------------------------------------
const qiBase = () => (env("QICARD_BASE_URL") || "https://uat-sandbox-3ds-api.qi.iq/api/v1").replace(/\/$/, "");
const qiHeaders = () => ({
  Authorization: `Basic ${btoa(`${env("QICARD_USERNAME")}:${env("QICARD_PASSWORD")}`)}`,
  "X-Terminal-Id": env("QICARD_TERMINAL_ID"),
  "Content-Type": "application/json",
});

export const qicard: PaymentProvider = {
  id: "qicard",
  currency: "IQD",
  configured: () => Boolean(env("QICARD_USERNAME") && env("QICARD_PASSWORD") && env("QICARD_TERMINAL_ID")),

  async createCheckout(order, ctx) {
    const p = await http<{ paymentId: string; formUrl: string; status: string }>("qicard", `${qiBase()}/payment`, {
      method: "POST",
      headers: qiHeaders(),
      body: JSON.stringify({
        requestId: order.id, // our order id (UUID, ≤ 36 chars) — idempotent per order
        amount: Math.round(order.amount),
        currency: "IQD",
        locale: ctx.locale === "ar" ? "ar_IQ" : "en_US",
        finishPaymentUrl: ctx.successUrl,
        notificationUrl: ctx.notifyUrl,
        additionalInfo: { orderId: order.id, plan: order.plan, period: order.period },
      }),
    });
    return { provider_ref: p.paymentId, checkout_url: p.formUrl };
  },

  async fetchStatus(order): Promise<StatusResult> {
    const p = await http<{ status: string; canceled?: boolean; amount?: number; confirmedAmount?: number; paymentId: string }>(
      "qicard", `${qiBase()}/payment/${encodeURIComponent(order.provider_ref ?? "")}/status`, { headers: qiHeaders() });
    if (p.canceled) return { status: "canceled" };
    if (p.status === "SUCCESS") {
      const paid = Number(p.confirmedAmount ?? p.amount ?? 0);
      if (paid + 0.001 < Math.round(order.amount)) return { status: "failed", raw: p };
      return { status: "paid", paymentId: p.paymentId };
    }
    if (p.status === "FAILED") return { status: "failed" };
    if (p.status === "EXPIRED") return { status: "expired" };
    return { status: "pending" }; // CREATED, FORM_SHOWED, AUTHENTICATION_REQUIRED, AUTHENTICATED …
  },

  async cancel(order) {
    if (!order.provider_ref) return;
    await http("qicard", `${qiBase()}/payment/${encodeURIComponent(order.provider_ref)}/cancel`, {
      method: "POST", headers: qiHeaders(), body: JSON.stringify({ requestId: crypto.randomUUID() }),
    }).catch(() => {});
  },
};

// ---------------------------------------------------------------------------
// FIB — First Iraqi Bank
// ---------------------------------------------------------------------------
const fibBase = () => (env("FIB_BASE_URL") || "https://fib.stage.fib.iq").replace(/\/$/, "");
let fibToken: { value: string; until: number } | null = null;
async function fibAuth(): Promise<string> {
  if (fibToken && fibToken.until > Date.now()) return fibToken.value;
  const r = await http<{ access_token: string; expires_in: number }>("fib", `${fibBase()}/auth/realms/fib-online-shop/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: env("FIB_CLIENT_ID"), client_secret: env("FIB_CLIENT_SECRET") }).toString(),
  });
  fibToken = { value: r.access_token, until: Date.now() + Math.max(10, r.expires_in - 10) * 1000 };
  return r.access_token;
}

export const fib: PaymentProvider = {
  id: "fib",
  currency: "IQD",
  configured: () => Boolean(env("FIB_CLIENT_ID") && env("FIB_CLIENT_SECRET")),

  async createCheckout(order, ctx) {
    const p = await http<{
      paymentId: string; qrCode: string; readableCode: string; validUntil: string;
      personalAppLink?: string; businessAppLink?: string; corporateAppLink?: string;
    }>("fib", `${fibBase()}/protected/v1/payments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await fibAuth()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        monetaryValue: { amount: moneyString(order.amount, "IQD"), currency: "IQD" },
        statusCallbackUrl: ctx.notifyUrl,
        description: ctx.description.slice(0, 50),
      }),
    });
    return {
      provider_ref: p.paymentId,
      checkout_url: null, // FIB has no hosted page: show the QR code / app links
      provider_data: {
        qr_code: p.qrCode, readable_code: p.readableCode,
        personal_app_link: p.personalAppLink ?? null, business_app_link: p.businessAppLink ?? null,
        corporate_app_link: p.corporateAppLink ?? null,
      },
      expires_at: p.validUntil,
    };
  },

  async fetchStatus(order): Promise<StatusResult> {
    const s = await http<{ status: string; decliningReason?: string; amount?: { amount: number | string; currency: string } }>(
      "fib", `${fibBase()}/protected/v1/payments/${encodeURIComponent(order.provider_ref ?? "")}/status`,
      { headers: { Authorization: `Bearer ${await fibAuth()}` } });
    if (s.status === "PAID") {
      if (s.amount && Number(s.amount.amount) + 0.001 < Math.round(order.amount)) return { status: "failed", raw: s };
      return { status: "paid", paymentId: order.provider_ref ?? undefined };
    }
    if (s.status === "DECLINED") {
      if (s.decliningReason === "PAYMENT_EXPIRATION") return { status: "expired" };
      if (s.decliningReason === "PAYMENT_CANCELLATION") return { status: "canceled" };
      return { status: "failed" };
    }
    return { status: "pending" }; // UNPAID
  },

  async cancel(order) {
    if (!order.provider_ref) return;
    await http("fib", `${fibBase()}/protected/v1/payments/${encodeURIComponent(order.provider_ref)}/cancel`, {
      method: "POST", headers: { Authorization: `Bearer ${await fibAuth()}` },
    }).catch(() => {});
  },
};

// ---------------------------------------------------------------------------
// ZainCash (v2)
// ---------------------------------------------------------------------------
const zcBase = () => (env("ZAINCASH_BASE_URL") || "https://pg-api-uat.zaincash.iq").replace(/\/$/, "");
let zcToken: { value: string; until: number } | null = null;
async function zcAuth(): Promise<string> {
  if (zcToken && zcToken.until > Date.now()) return zcToken.value;
  const r = await http<{ access_token: string; expires_in?: number }>("zaincash", `${zcBase()}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials", client_id: env("ZAINCASH_CLIENT_ID"), client_secret: env("ZAINCASH_CLIENT_SECRET"),
      scope: env("ZAINCASH_SCOPE") || "payment:read payment:write",
    }).toString(),
  });
  zcToken = { value: r.access_token, until: Date.now() + Math.max(30, (r.expires_in ?? 300) - 30) * 1000 };
  return r.access_token;
}

// deno-lint-ignore no-explicit-any
const pick = (o: any, ...paths: string[]) => paths.map((p) => p.split(".").reduce((a, k) => a?.[k], o)).find((v) => v != null);

export const zaincash: PaymentProvider = {
  id: "zaincash",
  currency: "IQD",
  configured: () => Boolean(env("ZAINCASH_CLIENT_ID") && env("ZAINCASH_CLIENT_SECRET") && env("ZAINCASH_SERVICE_TYPE")),

  async createCheckout(order, ctx) {
    const r = await http<Record<string, unknown>>("zaincash", `${zcBase()}/api/v2/payment-gateway/transaction/init`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await zcAuth()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        language: ctx.locale === "ar" ? "Ar" : "En",
        externalReferenceId: order.id,
        orderId: order.id,
        serviceType: env("ZAINCASH_SERVICE_TYPE"),
        amount: { value: Math.round(order.amount), currency: "IQD" },
        redirectUrls: { successUrl: ctx.successUrl, failureUrl: ctx.cancelUrl },
      }),
    });
    const transactionId = pick(r, "transactionDetails.transactionId", "transactionId", "data.transactionId");
    const redirectUrl = pick(r, "redirectUrl", "transactionDetails.redirectUrl", "data.redirectUrl");
    if (!transactionId || !redirectUrl) throw new Error("ZainCash did not return a transaction");
    return { provider_ref: String(transactionId), checkout_url: String(redirectUrl), expires_at: (pick(r, "expiryTime", "transactionDetails.expiryTime") as string) ?? null };
  },

  async fetchStatus(order): Promise<StatusResult> {
    const r = await http<Record<string, unknown>>("zaincash",
      `${zcBase()}/api/v2/payment-gateway/transaction/inquiry/${encodeURIComponent(order.provider_ref ?? "")}`,
      { headers: { Authorization: `Bearer ${await zcAuth()}` } });
    const status = String(pick(r, "status", "transactionDetails.status", "currentStatus", "data.status") ?? "");
    if (status === "SUCCESS") return { status: "paid", paymentId: order.provider_ref ?? undefined };
    if (status === "FAILED") return { status: "failed" };
    if (status === "EXPIRED") return { status: "expired" };
    if (status === "REFUNDED") return { status: "canceled" };
    return { status: "pending" }; // PENDING, OTP_SENT, CUSTOMER_AUTHENTICATION_REQUIRED
  },
};

/** Verifies an HS256 JWT (ZainCash redirect/webhook tokens) and returns its claims, or null. */
export async function verifyHs256(token: string, secret: string): Promise<Record<string, unknown> | null> {
  const parts = token.split(".");
  if (parts.length !== 3 || !secret) return null;
  const dec = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  try {
    const header = JSON.parse(dec(parts[0]));
    if (header.alg !== "HS256") return null; // never accept "none" or other algorithms
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const sig = Uint8Array.from(dec(parts[2]), (c) => c.charCodeAt(0));
    const ok = await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const claims = JSON.parse(dec(parts[1]));
    if (claims.exp && Number(claims.exp) * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}
