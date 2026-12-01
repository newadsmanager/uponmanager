// contact — public contact form (no sign-in). Rate limited per IP, honeypot for bots.
//   POST { name, email, subject?, message, locale?, website? }   (website must be empty)
// Deploy with verify_jwt = false.

import { HttpError, json, readJson, requireString, serve } from "../_shared/http.ts";
import { adminClient, notify, rateLimit } from "../_shared/supabase.ts";

serve("contact", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const body = await readJson(req, 16_000);
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  await rateLimit(`contact:${ip}`, 3, 3600);

  if (typeof body.website === "string" && body.website.trim()) return json(req, { ok: true }); // honeypot: pretend success

  const name = requireString(body.name, "name", { max: 120 });
  const email = requireString(body.email, "email", { max: 254, pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ });
  const message = requireString(body.message, "message", { max: 5000 });
  if (message.length < 5) throw new HttpError(400, "Message too short", "validation_error");
  const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 200) : null;

  const db = adminClient();
  const { error } = await db.from("contact_messages").insert({
    name, email: email.toLowerCase(), subject, message, locale: body.locale === "ar" ? "ar" : "en",
  });
  if (error) throw error;

  // Tell platform admins.
  const { data: admins } = await db.from("user_roles").select("user_id").in("role", ["admin", "super_admin"]).limit(20);
  for (const a of admins ?? []) {
    await notify(a.user_id, null, {
      type: "info",
      title: { en: "New contact message", ar: "رسالة تواصل جديدة" },
      body: { en: `${name}: ${subject ?? message.slice(0, 80)}`, ar: `${name}: ${subject ?? message.slice(0, 80)}` },
      link: "/admin/dashboard.html#messages",
    });
  }
  return json(req, { ok: true });
});
