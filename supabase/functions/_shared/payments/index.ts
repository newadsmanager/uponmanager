// Provider registry + manual methods (bank transfer, simulation) + pricing.
import { stripe } from "./stripe.ts";
import { paypal } from "./paypal.ts";
import { fib, qicard, zaincash } from "./iraq.ts";
import { env, type PaymentOrder, type PaymentProvider, type ProviderId } from "./types.ts";

export * from "./types.ts";

/** Bank transfer: customer transfers with a reference code; an admin confirms it. */
const bankTransfer: PaymentProvider = {
  id: "bank_transfer",
  currency: "IQD",
  configured: () => true,
  createCheckout(order) {
    const reference = `AIA-${order.id.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
    return Promise.resolve({ provider_ref: reference, checkout_url: null, provider_data: { reference }, status: "awaiting_confirmation" as const });
  },
  fetchStatus(order) {
    return Promise.resolve({ status: order.status });
  },
};

/** BILLING_SIMULATION=true: a fake checkout to test the whole flow without real money. */
const simulated: PaymentProvider = {
  id: "simulated",
  currency: "USD",
  configured: () => env("BILLING_SIMULATION").toLowerCase() === "true",
  createCheckout(order, ctx) {
    return Promise.resolve({ provider_ref: `sim_${order.id}`, checkout_url: `${ctx.successUrl}&simulate=1` });
  },
  fetchStatus(order) {
    return Promise.resolve({ status: order.status });
  },
};

export const PROVIDERS: Record<ProviderId, PaymentProvider> = { stripe, paypal, qicard, fib, zaincash, bank_transfer: bankTransfer, simulated };
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export interface PlanPrice { price_usd?: number; price_iqd?: number; label?: string }

/** Amount for a plan/period in the provider's currency. Yearly = monthly × yearly_months_charged. */
export function priceFor(plan: PlanPrice, period: "monthly" | "yearly", currency: "USD" | "IQD", yearlyMonths: number): number | null {
  const monthly = currency === "IQD" ? Number(plan.price_iqd) : Number(plan.price_usd);
  if (!(monthly > 0)) return null;
  const months = period === "yearly" ? Math.max(1, Math.min(12, yearlyMonths || 10)) : 1;
  return currency === "IQD" ? Math.round(monthly * months) : Math.round(monthly * months * 100) / 100;
}

export function describeOrder(order: Pick<PaymentOrder, "plan" | "period">, label?: string): string {
  return `AI Ads Manager – ${label ?? order.plan} (${order.period === "yearly" ? "12 months" : "1 month"})`;
}
