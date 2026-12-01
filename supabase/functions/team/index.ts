// team — members and invitations of a business.
//
//   POST { action: "list" }                         (viewer+)  → members (+ invitations for admin+), seat usage
//   POST { action: "invite", email, role }          (owner)    → invite link (share it; valid 7 days)
//   POST { action: "revoke", invitation_id }        (owner)
//   POST { action: "update_role", user_id, role }   (owner)
//   POST { action: "remove", user_id }              (owner)    — or a member removing themself ("leave")
//   POST { action: "accept", token }                (signed in) → joins if the invite email matches the account
//
// Seat limit = plan_limits.<plan>.users (members + pending invitations).

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, notify, rateLimit, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { randomToken } from "../_shared/crypto.ts";

const ROLES = ["admin", "editor", "viewer"];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function seats(businessId: string) {
  const db = adminClient();
  const [{ data: limits }, { count: members }, { count: invites }] = await Promise.all([
    db.rpc("get_plan_limits", { p_business_id: businessId }),
    db.from("business_members").select("user_id", { count: "exact", head: true }).eq("business_id", businessId),
    db.from("business_invitations").select("id", { count: "exact", head: true }).eq("business_id", businessId)
      .is("accepted_at", null).is("revoked_at", null).gt("expires_at", new Date().toISOString()),
  ]);
  return { limit: Number(limits?.users ?? 1), used: (members ?? 0) + (invites ?? 0) };
}

serve("team", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const { user } = await requireUser(req);
  const body = await readJson(req);
  const action = requireString(body.action, "action", { max: 20 });
  const db = adminClient();

  if (action === "accept") {
    await rateLimit(`team-accept:${user.id}`, 10, 600);
    const token = requireString(body.token, "token", { max: 100, pattern: /^[0-9a-f]{64}$/ });
    const { data: inv } = await db.from("business_invitations").select("*").eq("token_hash", await sha256Hex(token)).maybeSingle();
    if (!inv || inv.revoked_at || inv.accepted_at || new Date(inv.expires_at) < new Date()) {
      throw new HttpError(410, "Invitation invalid or expired", "invite_invalid");
    }
    if ((user.email ?? "").toLowerCase() !== inv.email) throw new HttpError(403, "Invitation is for another email", "invite_email_mismatch");
    const { error } = await db.from("business_members").upsert(
      { business_id: inv.business_id, user_id: user.id, role: inv.role, invited_by: inv.invited_by },
      { onConflict: "business_id,user_id", ignoreDuplicates: true });
    if (error) throw error;
    await db.from("business_invitations").update({ accepted_at: new Date().toISOString(), accepted_by: user.id }).eq("id", inv.id);
    await audit({ actorId: user.id, businessId: inv.business_id, action: "team.joined", entityType: "user", entityId: user.id, req, metadata: { role: inv.role } });
    if (inv.invited_by) {
      await notify(inv.invited_by, inv.business_id, {
        type: "success",
        title: { en: "Team member joined", ar: "انضم عضو إلى الفريق" },
        body: { en: `${user.email} accepted your invitation.`, ar: `قبل ${user.email} دعوتك.` },
        link: "/dashboard/team.html",
      });
    }
    return json(req, { business_id: inv.business_id });
  }

  if (action === "list") {
    const business = await requireBusiness(user.id, body.business_id, "viewer");
    const { data: members } = await db.from("business_members").select("user_id, role, created_at").eq("business_id", business.id).order("created_at");
    const ids = (members ?? []).map((m) => m.user_id);
    const { data: profiles } = ids.length ? await db.from("profiles").select("id, email, full_name").in("id", ids) : { data: [] };
    const byId = new Map((profiles ?? []).map((p) => [p.id, p]));
    let invitations: unknown[] = [];
    if (["owner", "admin"].includes(business.role)) {
      const { data } = await db.from("business_invitations").select("id, email, role, expires_at, created_at")
        .eq("business_id", business.id).is("accepted_at", null).is("revoked_at", null).gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false });
      invitations = data ?? [];
    }
    return json(req, {
      role: business.role,
      seats: await seats(business.id),
      members: (members ?? []).map((m) => ({ ...m, email: byId.get(m.user_id)?.email, full_name: byId.get(m.user_id)?.full_name, me: m.user_id === user.id })),
      invitations,
    });
  }

  if (action === "remove" && body.user_id === user.id) {
    // Leaving a business (not allowed for its owner).
    const business = await requireBusiness(user.id, body.business_id, "viewer");
    if (business.role === "owner") throw new HttpError(409, "The owner cannot leave", "owner_cannot_leave");
    await db.from("business_members").delete().eq("business_id", business.id).eq("user_id", user.id);
    await audit({ actorId: user.id, businessId: business.id, action: "team.left", req });
    return json(req, { ok: true });
  }

  const business = await requireBusiness(user.id, body.business_id, "owner");
  await rateLimit(`team:${user.id}`, 30, 600);

  if (action === "invite") {
    const email = requireString(body.email, "email", { max: 254 }).toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, "Invalid email", "validation_error");
    const role = String(body.role ?? "");
    if (!ROLES.includes(role)) throw new HttpError(400, "Invalid role", "validation_error");
    const s = await seats(business.id);
    if (s.used >= s.limit) throw new HttpError(402, "Seat limit reached", "plan_limit_users");
    const { data: existing } = await db.from("profiles").select("id").eq("email", email).maybeSingle();
    if (existing) {
      const { data: member } = await db.from("business_members").select("user_id").eq("business_id", business.id).eq("user_id", existing.id).maybeSingle();
      if (member) throw new HttpError(409, "Already a member", "already_member");
    }
    const token = randomToken(32);
    const { data: inv, error } = await db.from("business_invitations").insert({
      business_id: business.id, email, role, token_hash: await sha256Hex(token), invited_by: user.id,
      expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    }).select("id, email, role, expires_at").single();
    if (error) throw error;
    if (existing) {
      await notify(existing.id, business.id, {
        type: "info",
        title: { en: `Invitation to join ${business.name}`, ar: `دعوة للانضمام إلى ${business.name}` },
        body: { en: "Ask the sender for the invitation link to accept.", ar: "اطلب رابط الدعوة من المرسل لقبولها." },
      });
    }
    await audit({ actorId: user.id, businessId: business.id, action: "team.invited", entityType: "invitation", entityId: inv.id, req, metadata: { email, role } });
    const base = (Deno.env.get("APP_URL") ?? "").replace(/\/$/, "");
    return json(req, { invitation: inv, link: `${base}/dashboard/accept-invite.html?token=${token}` });
  }

  if (action === "revoke") {
    if (typeof body.invitation_id !== "string" || !UUID_RE.test(body.invitation_id)) throw new HttpError(400, "Invalid invitation_id", "validation_error");
    await db.from("business_invitations").update({ revoked_at: new Date().toISOString() }).eq("id", body.invitation_id).eq("business_id", business.id);
    await audit({ actorId: user.id, businessId: business.id, action: "team.invite_revoked", entityId: body.invitation_id, req });
    return json(req, { ok: true });
  }

  if (action === "update_role" || action === "remove") {
    if (typeof body.user_id !== "string" || !UUID_RE.test(body.user_id)) throw new HttpError(400, "Invalid user_id", "validation_error");
    const { data: target } = await db.from("business_members").select("role").eq("business_id", business.id).eq("user_id", body.user_id).maybeSingle();
    if (!target) throw new HttpError(404, "Member not found", "not_found");
    if (target.role === "owner") throw new HttpError(409, "The owner cannot be changed", "owner_protected");
    if (action === "update_role") {
      const role = String(body.role ?? "");
      if (!ROLES.includes(role)) throw new HttpError(400, "Invalid role", "validation_error");
      await db.from("business_members").update({ role }).eq("business_id", business.id).eq("user_id", body.user_id);
      await audit({ actorId: user.id, businessId: business.id, action: "team.role_changed", entityType: "user", entityId: body.user_id, req, metadata: { from: target.role, to: role } });
    } else {
      await db.from("business_members").delete().eq("business_id", business.id).eq("user_id", body.user_id);
      await audit({ actorId: user.id, businessId: business.id, action: "team.removed", entityType: "user", entityId: body.user_id, req });
    }
    return json(req, { ok: true });
  }

  throw new HttpError(400, "Unknown action", "validation_error");
});
