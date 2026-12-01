// Payment security + pricing.  Run: deno test tests/
import { deepStrictEqual as eq, ok } from "node:assert";
import { verifyStripeSignature } from "../_shared/payments/stripe.ts";
import { verifyHs256 } from "../_shared/payments/iraq.ts";
import { priceFor } from "../_shared/payments/index.ts";

const enc = new TextEncoder();
async function hmacHex(secret: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(msg))), (b) => b.toString(16).padStart(2, "0")).join("");
}
const b64url = (b: Uint8Array | string) => btoa(typeof b === "string" ? b : String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function jwt(payload: object, secret: string, alg = "HS256") {
  const h = b64url(JSON.stringify({ alg, typ: "JWT" }));
  const p = b64url(JSON.stringify(payload));
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`${h}.${p}`))));
  return `${h}.${p}.${s}`;
}

Deno.test("Stripe signature: valid, tampered, stale", async () => {
  const secret = "whsec_test";
  const body = '{"type":"checkout.session.completed"}';
  const t = 1_800_000_000;
  const header = `t=${t},v1=${await hmacHex(secret, `${t}.${body}`)}`;
  ok(await verifyStripeSignature(body, header, secret, t + 10));
  ok(!(await verifyStripeSignature(body + " ", header, secret, t + 10)));
  ok(!(await verifyStripeSignature(body, header, "whsec_other", t + 10)));
  ok(!(await verifyStripeSignature(body, header, secret, t + 3600)));
});

Deno.test("ZainCash JWT: HS256 only, signature and expiry checked", async () => {
  const secret = "zc_api_key";
  const good = await jwt({ transactionId: "tx1", exp: Math.floor(Date.now() / 1000) + 60 }, secret);
  eq((await verifyHs256(good, secret))?.transactionId, "tx1");
  eq(await verifyHs256(good, "wrong"), null);
  eq(await verifyHs256(await jwt({ transactionId: "tx1", exp: 1 }, secret), secret), null);
  const none = `${b64url(JSON.stringify({ alg: "none" }))}.${b64url(JSON.stringify({ transactionId: "x" }))}.`;
  eq(await verifyHs256(none, secret), null);
});

Deno.test("prices per currency and period", () => {
  const plan = { price_usd: 29, price_iqd: 38000 };
  eq(priceFor(plan, "monthly", "USD", 10), 29);
  eq(priceFor(plan, "yearly", "USD", 10), 290);
  eq(priceFor(plan, "yearly", "IQD", 10), 380000);
  eq(priceFor({ price_usd: 29 }, "monthly", "IQD", 10), null);
});
