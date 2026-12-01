// Authenticates calls from pg_cron (scripts/schedule-jobs.sql) via a shared secret header.
import { HttpError } from "./http.ts";

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the request carries the valid cron secret. Throws if it carries a wrong one. */
export function isCronRequest(req: Request): boolean {
  const given = req.headers.get("x-cron-secret");
  if (!given) return false;
  const expected = Deno.env.get("CRON_SECRET") ?? "";
  if (expected.length < 32 || !constantTimeEqual(given, expected)) {
    throw new HttpError(401, "Invalid cron secret", "unauthorized");
  }
  return true;
}

/** Runs async jobs with limited parallelism and collects per-item errors. */
export async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<{ ok: number; failed: number }> {
  let ok = 0;
  let failed = 0;
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try {
        await fn(item);
        ok++;
      } catch (err) {
        failed++;
        console.error("job item failed", (err as Error).message);
      }
    }
  });
  await Promise.all(workers);
  return { ok, failed };
}
