// Tests the Responses API client against mocked HTTP responses (no network).
import { deepStrictEqual as assertEquals, rejects } from "node:assert";
import { structuredCompletion } from "../_shared/openai.ts";

Deno.env.set("OPENAI_API_KEY", "test-key");
const realFetch = globalThis.fetch;
const req = { schemaName: "t", schema: { type: "object" }, system: "s", userText: "u", imageUrls: ["https://x/img.jpg"] };

Deno.test("parses output_text from a Responses API message", async () => {
  let sent: Record<string, unknown> = {};
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Response(JSON.stringify({
      model: "gpt-5.5", usage: { total_tokens: 42 },
      output: [{ type: "message", content: [{ type: "output_text", text: '{"ok":true}' }] }],
    }), { status: 200 });
  }) as typeof fetch;
  const r = await structuredCompletion<{ ok: boolean }>(req);
  assertEquals(r.data, { ok: true });
  assertEquals(r.tokens, 42);
  // deno-lint-ignore no-explicit-any
  assertEquals((sent as any).text.format.strict, true);
  // deno-lint-ignore no-explicit-any
  assertEquals((sent as any).input[1].content[1].type, "input_image");
  globalThis.fetch = realFetch;
});

Deno.test("retries on 429 then succeeds", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) return new Response("{}", { status: 429, headers: { "Retry-After": "0" } });
    return new Response(JSON.stringify({ output_text: '{"n":1}' }), { status: 200 });
  }) as typeof fetch;
  const r = await structuredCompletion<{ n: number }>(req);
  assertEquals([r.data.n, calls], [1, 2]);
  globalThis.fetch = realFetch;
});

Deno.test("refusal becomes ai_refused", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }],
  }), { status: 200 })) as typeof fetch;
  await rejects(structuredCompletion(req), (e: { code: string }) => e.code === "ai_refused");
  globalThis.fetch = realFetch;
});

Deno.test("insufficient quota becomes ai_quota", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    error: { code: "insufficient_quota", message: "You exceeded your current quota" },
  }), { status: 429 })) as typeof fetch;
  await rejects(structuredCompletion(req), (e: { code: string }) => e.code === "ai_quota");
  globalThis.fetch = realFetch;
});

Deno.test("invalid configured model falls back to gpt-4.1-mini", async () => {
  let calls = 0;
  let sentModel = "";
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    calls++;
    const body = JSON.parse(String(init.body));
    sentModel = body.model;
    if (calls === 1) return new Response(JSON.stringify({
      error: { code: "model_not_found", message: "The model does not exist" },
    }), { status: 400 });
    return new Response(JSON.stringify({ output_text: '{"ok":true}' }), { status: 200 });
  }) as typeof fetch;
  await structuredCompletion<{ ok: boolean }>(req);
  assertEquals([sentModel, calls], ["gpt-4.1-mini", 2]);
  globalThis.fetch = realFetch;
});
