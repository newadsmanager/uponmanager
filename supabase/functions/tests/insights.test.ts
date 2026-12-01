// Insights window + simulation safety.  Run: deno test tests/
import { deepStrictEqual as eq, ok } from "node:assert";
import { simulateInsights, syncWindow } from "../_shared/insights.ts";

const c = {
  id: "11111111-1111-1111-1111-111111111111", objective: "OUTCOME_TRAFFIC", status: "active",
  start_time: "2026-10-01T00:00:00Z", end_time: "2026-10-08T00:00:00Z", published_at: "2026-10-01T00:00:00Z",
  lifetime_budget_cents: 28000, insights_synced_at: null,
};

Deno.test("first sync covers the whole flight; later syncs only the last 3 days", () => {
  eq(syncWindow(c, new Date("2026-10-05T12:00:00Z")), { since: "2026-10-01", until: "2026-10-05" });
  eq(syncWindow({ ...c, insights_synced_at: "2026-10-05T00:00:00Z" }, new Date("2026-10-07T12:00:00Z")), { since: "2026-10-04", until: "2026-10-07" });
  eq(syncWindow({ ...c, published_at: "2026-11-01T00:00:00Z" }, new Date("2026-10-20T00:00:00Z")), null);
});

Deno.test("simulated spend never exceeds the lifetime budget", () => {
  const rows = simulateInsights(c, { since: "2026-10-01", until: "2026-10-08" });
  const spend = rows.reduce((a, r) => a + Number(r.spend), 0);
  ok(spend <= 280.0001, `spend ${spend}`);
  ok(rows.every((r) => Number(r.inline_link_clicks) <= Number(r.impressions)));
  eq(rows.length, 8);
});
