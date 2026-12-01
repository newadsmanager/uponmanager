// Shared HTTP helpers: CORS, JSON responses, typed errors, request wrapper.

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, message: string, code = "error", details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function allowedOrigins(): string[] {
  const configured = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  return [...new Set([
    ...configured,
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "http://localhost:5173",
  ])];
}

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  const list = allowedOrigins();
  const allow = list.includes(origin) ? origin : (list[0] ?? "");
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(req),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function redirect(url: string): Response {
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
}

export async function readJson<T = Record<string, unknown>>(req: Request, maxBytes = 64_000): Promise<T> {
  const type = req.headers.get("Content-Type") ?? "";
  if (!type.includes("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json", "unsupported_media_type");
  }
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, "Request body too large", "payload_too_large");
  try {
    const data = JSON.parse(text || "{}");
    if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error();
    return data as T;
  } catch {
    throw new HttpError(400, "Invalid JSON body", "invalid_json");
  }
}

export function requireString(value: unknown, name: string, opts: { max?: number; pattern?: RegExp } = {}): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new HttpError(400, `"${name}" is required`, "validation_error", { field: name });
  }
  const v = value.trim();
  if (opts.max && v.length > opts.max) {
    throw new HttpError(400, `"${name}" is too long`, "validation_error", { field: name });
  }
  if (opts.pattern && !opts.pattern.test(v)) {
    throw new HttpError(400, `"${name}" has an invalid format`, "validation_error", { field: name });
  }
  return v;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Wraps a handler with CORS preflight, error mapping and structured logging. */
export function serve(name: string, handler: (req: Request) => Promise<Response>) {
  Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(req) });
    const started = Date.now();
    try {
      const res = await handler(req);
      console.log(JSON.stringify({ fn: name, method: req.method, status: res.status, ms: Date.now() - started }));
      return res;
    } catch (err) {
      if (err instanceof HttpError) {
        console.warn(JSON.stringify({ fn: name, status: err.status, code: err.code, msg: err.message }));
        return json(req, { error: { code: err.code, message: err.message, details: err.details ?? null } }, err.status);
      }
      console.error(JSON.stringify({ fn: name, status: 500, msg: String(err), stack: (err as Error)?.stack }));
      return json(req, { error: { code: "internal_error", message: "Unexpected server error. Please try again." } }, 500);
    }
  });
}
