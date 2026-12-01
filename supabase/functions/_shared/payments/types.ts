// Common interface for every payment provider.
export type ProviderId = "stripe" | "paypal" | "qicard" | "fib" | "zaincash" | "bank_transfer" | "simulated";
export type OrderStatus = "pending" | "awaiting_confirmation" | "paid" | "failed" | "canceled" | "expired";

export interface PaymentOrder {
  id: string;
  business_id: string;
  user_id: string | null;
  plan: string;
  period: "monthly" | "yearly";
  provider: ProviderId;
  amount: number; // major units (USD dollars or whole IQD)
  currency: "USD" | "IQD";
  status: OrderStatus;
  provider_ref: string | null;
  provider_data: Record<string, unknown>;
  created_at: string;
}

export interface CheckoutContext {
  successUrl: string; // where the customer returns after paying
  cancelUrl: string; // where the customer returns after cancelling / failing
  notifyUrl: string; // server-to-server webhook for this provider
  locale: "en" | "ar";
  customerEmail?: string;
  description: string;
}

export interface CheckoutResult {
  provider_ref: string;
  checkout_url?: string | null; // hosted payment page (null for QR / bank transfer)
  provider_data?: Record<string, unknown>; // e.g. FIB QR code, bank reference
  status?: OrderStatus; // default "pending"
  expires_at?: string | null;
}

export interface StatusResult {
  status: OrderStatus;
  paymentId?: string;
  raw?: unknown;
}

export interface PaymentProvider {
  id: ProviderId;
  currency: "USD" | "IQD";
  /** True when all required secrets are present. */
  configured(): boolean;
  createCheckout(order: PaymentOrder, ctx: CheckoutContext): Promise<CheckoutResult>;
  /** Authoritative status straight from the provider's API. */
  fetchStatus(order: PaymentOrder): Promise<StatusResult>;
  cancel?(order: PaymentOrder): Promise<void>;
}

export const env = (k: string) => Deno.env.get(k) ?? "";

/** fetch with timeout and JSON parsing; throws a ProviderError on non-2xx. */
export class ProviderError extends Error {
  constructor(public provider: string, public status: number, message: string, public body?: unknown) {
    super(`${provider}: ${message}`);
  }
}

export async function http<T>(provider: string, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20_000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!res.ok) {
      console.error(`${provider} HTTP ${res.status}`, typeof text === "string" ? text.slice(0, 400) : "");
      throw new ProviderError(provider, res.status, `request failed (${res.status})`, body);
    }
    return body as T;
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(provider, 0, (e as Error).name === "AbortError" ? "timeout" : String(e));
  } finally {
    clearTimeout(timer);
  }
}

/** Money as a fixed 2-decimal string (USD) or whole number string (IQD). */
export const moneyString = (amount: number, currency: string) =>
  currency === "IQD" ? String(Math.round(amount)) : amount.toFixed(2);
