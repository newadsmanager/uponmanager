// OpenAI Responses API client with Structured Outputs (strict JSON Schema).
// Secrets: OPENAI_API_KEY, OPENAI_MODEL (default gpt-5.5), AI_SIMULATION=true for offline dev.

import { HttpError } from "./http.ts";

export function aiConfig() {
  return {
    simulated: (Deno.env.get("AI_SIMULATION") ?? "false").toLowerCase() === "true",
    apiKey: Deno.env.get("OPENAI_API_KEY") ?? "",
    model: Deno.env.get("OPENAI_MODEL") ?? "gpt-5.5",
  };
}

export interface StructuredRequest {
  schemaName: string;
  schema: Record<string, unknown>;
  system: string;
  userText: string;
  imageUrls?: string[];
  maxOutputTokens?: number;
}

export interface StructuredResult<T> {
  data: T;
  tokens: number;
  model: string;
}

/** Calls the model and returns JSON that is guaranteed to match `schema`. */
export async function structuredCompletion<T>(req: StructuredRequest): Promise<StructuredResult<T>> {
  const cfg = aiConfig();
  if (!cfg.apiKey) throw new HttpError(503, "AI is not configured on the server", "ai_not_configured");

  const content: Record<string, unknown>[] = [{ type: "input_text", text: req.userText }];
  for (const url of req.imageUrls ?? []) content.push({ type: "input_image", image_url: url, detail: "low" });

  const body: Record<string, unknown> = {
    model: cfg.model,
    input: [
      { role: "system", content: [{ type: "input_text", text: req.system }] },
      { role: "user", content },
    ],
    text: { format: { type: "json_schema", name: req.schemaName, schema: req.schema, strict: true } },
    max_output_tokens: req.maxOutputTokens ?? 4000,
    store: false,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => ({}));
      const errorCode = String((json as { error?: { code?: string; type?: string } })?.error?.code ?? "");
      const errorType = String((json as { error?: { code?: string; type?: string } })?.error?.type ?? "");

      if (res.status === 429) {
        if (errorCode.includes("insufficient_quota") || errorCode.includes("billing") || errorType.includes("insufficient_quota") || /quota|billing/i.test(String((json as { error?: { message?: string } })?.error?.message ?? ""))) {
          throw new HttpError(402, "OpenAI credits or quota are unavailable. Check the OpenAI account billing and usage limits.", "ai_quota");
        }
        lastError = new HttpError(503, "The AI service is busy. Please try again shortly.", "ai_busy");
        const retryAfter = Number(res.headers.get("Retry-After")) || 2 ** attempt * 2;
        await new Promise((r) => setTimeout(r, Math.min(retryAfter, 15) * 1000));
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        throw new HttpError(502, "The OpenAI API key is invalid or lacks access.", "ai_auth");
      }

      if (res.status === 400 && (errorCode === "model_not_found" || /model.*not.*exist|invalid.*model/i.test(errorType))) {
        if (body.model !== "gpt-4.1-mini") {
          body.model = "gpt-4.1-mini";
          continue;
        }
        throw new HttpError(502, "The configured OpenAI model is unavailable.", "ai_model");
      }

      if (res.status >= 500) {
        lastError = new HttpError(503, "The AI service is busy. Please try again shortly.", "ai_busy");
        await new Promise((r) => setTimeout(r, 2 ** attempt * 2 * 1000));
        continue;
      }

      if (!res.ok) {
        console.error("openai error", res.status, JSON.stringify(json).slice(0, 500));
        throw new HttpError(502, "The AI request failed.", "ai_failed");
      }
      const text = extractOutputText(json);
      if (!text) throw new HttpError(502, "The AI declined or returned no content.", "ai_refused");
      return { data: JSON.parse(text) as T, tokens: json?.usage?.total_tokens ?? 0, model: json?.model ?? cfg.model };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastError instanceof HttpError) throw lastError;
  throw new HttpError(504, "The AI service did not respond in time.", "ai_timeout");
}

// deno-lint-ignore no-explicit-any
function extractOutputText(json: any): string | null {
  if (typeof json?.output_text === "string" && json.output_text) return json.output_text;
  for (const item of json?.output ?? []) {
    if (item?.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part?.type === "refusal") return null;
      if (part?.type === "output_text" && part.text) return part.text;
    }
  }
  return null;
}

/** Helper to build strict object schemas (all properties required, no extras). */
export function obj(properties: Record<string, unknown>): Record<string, unknown> {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}
export const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
export const int = (description?: string) => ({ type: "integer", ...(description ? { description } : {}) });
export const num = (description?: string) => ({ type: "number", ...(description ? { description } : {}) });
export const bool = () => ({ type: "boolean" });
export const arr = (items: unknown, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
export const enm = (values: string[], description?: string) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
