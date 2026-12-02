// Loads a decrypted Meta client for a business (server-side only).
import { HttpError } from "./http.ts";
import { adminClient } from "./supabase.ts";
import { decryptSecret } from "./crypto.ts";
import { MetaClient, metaConfig } from "./meta.ts";

export interface MetaContext {
  client: MetaClient;
  connectionId: string;
  simulated: boolean;
}

/** Uses the given connection, or the business's first active one. */
export async function metaForBusiness(businessId: string, connectionId?: string): Promise<MetaContext> {
  let q = adminClient()
    .from("meta_connections")
    .select("id, access_token_encrypted, token_iv, status, is_simulated")
    .eq("business_id", businessId)
    .eq("status", "active");
  if (connectionId) q = q.eq("id", connectionId);
  const { data, error } = await q.order("created_at").limit(1).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(409, "Connect Facebook first.", "meta_not_connected");

  const cfg = metaConfig();
  if (data.is_simulated !== cfg.simulated) {
    throw new HttpError(409, "Connection mode does not match server mode.", "mode_mismatch");
  }
  const token = await decryptSecret(data.access_token_encrypted, data.token_iv);
  return { client: new MetaClient(token, cfg), connectionId: data.id, simulated: cfg.simulated };
}

/** Resolves free-text interest keywords to real Meta interest IDs. Unknown ones are dropped. */
export async function resolveInterests(meta: MetaClient, keywords: string[]): Promise<{ id: string; name: string }[]> {
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const kw of keywords.slice(0, 6)) {
    const q = String(kw).trim().slice(0, 60);
    if (!q) continue;
    try {
      const res = await meta.get<{ data: { id: string; name: string }[] }>("search", { type: "adinterest", q, limit: 1 });
      const hit = res.data?.[0];
      if (hit?.id && !seen.has(hit.id)) {
        seen.add(hit.id);
        out.push({ id: String(hit.id), name: hit.name });
      }
    } catch (e) {
      console.warn("interest lookup failed", q, (e as Error).message);
    }
  }
  return out;
}

/** Finds a city key for geo targeting, restricted to the given countries. */
export async function resolveCity(meta: MetaClient, city: string, countries: string[]) {
  const res = await meta.get<{ data: { key: string; name: string; type: string; country_code: string }[] }>("search", {
    type: "adgeolocation",
    q: city.slice(0, 80),
    location_types: ["city"],
    limit: 5,
  });
  const hits = (res.data ?? []).filter((c) => c.type === "city");
  const hit = hits.find((c) => countries.includes(c.country_code)) ?? (meta.simulated ? hits[0] : undefined);
  return hit ? { key: String(hit.key), name: hit.name, radius: 15, distance_unit: "kilometer" as const } : null;
}

/** Finds city keys for geo targeting for multiple cities, restricted to the given countries. */
export async function resolveCities(meta: MetaClient, cities: string[], countries: string[]) {
  const resolved: { key: string; name: string; radius: number; distance_unit: "kilometer" }[] = [];
  for (const cityName of cities.slice(0, 10)) {
    const city = await resolveCity(meta, cityName, countries);
    if (city) resolved.push(city);
  }
  return resolved;
}
