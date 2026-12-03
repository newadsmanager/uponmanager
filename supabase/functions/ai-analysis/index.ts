// ai-analysis — AI creative analysis and AI campaign configuration.
//
//   POST { action: "analyze",   creative_id, frame_paths?: string[] }      (auth)
//        → { analysis }   (frames = JPEG stills the browser extracted from a video)
//   POST { action: "recommend", creative_id, analysis_id, input: WizardInput } (auth)
//        → { recommendation }  status: validated | needs_clarification | rejected
//
// Every AI output uses a strict JSON schema and is re-validated server-side.

import { HttpError, json, readJson, requireString, serve, UUID_RE } from "../_shared/http.ts";
import { adminClient, audit, rateLimit, requireActiveSubscription, requireBusiness, requireUser } from "../_shared/supabase.ts";
import { aiConfig, structuredCompletion } from "../_shared/openai.ts";
import {
  ANALYSIS_SCHEMA, normalizeRecommendation, RECOMMENDATION_SCHEMA, validateWizardInput,
  type AiRecommendation, type RulesRow, type WizardInput,
} from "../_shared/campaign-rules.ts";
import { metaForBusiness, resolveCities, resolveInterests } from "../_shared/meta-connection.ts";

const BUCKET = "creatives";
const LANG_NAME: Record<string, string> = { en: "English", ar: "Modern Standard Arabic" };

serve("ai-analysis", async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "Method not allowed", "method_not_allowed");
  const { user } = await requireUser(req);
  const body = await readJson(req, 32_000);
  const action = requireString(body.action, "action", { max: 20 });
  const business = await requireBusiness(user.id, body.business_id, "editor");
  await requireActiveSubscription(business.id);

  if (action === "analyze") return await analyze(req, user.id, business.id, body);
  if (action === "recommend") return await recommend(req, user.id, business.id, body);
  if (action === "translate") return await translateAnalysis(req, user.id, business.id, body);
  if (action === "locations") return await locations(req, business.id, body);
  if (action === "import_url") return await importPublicVideo(req, user.id, business.id, body);
  throw new HttpError(400, "Unknown action", "validation_error");
});

async function userLocale(userId: string): Promise<"en" | "ar"> {
  const { data } = await adminClient().from("profiles").select("locale").eq("id", userId).maybeSingle();
  return data?.locale === "ar" ? "ar" : "en";
}

async function loadCreative(businessId: string, creativeId: unknown) {
  if (typeof creativeId !== "string" || !UUID_RE.test(creativeId)) throw new HttpError(400, "Invalid creative_id", "validation_error");
  const { data, error } = await adminClient().from("uploaded_creatives")
    .select("id, business_id, storage_path, file_name, media_type, mime_type, width, height, duration_seconds, status")
    .eq("id", creativeId).eq("business_id", businessId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Creative not found", "not_found");
  return data;
}

async function signedUrls(paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const { data, error } = await adminClient().storage.from(BUCKET).createSignedUrls(paths, 600);
  if (error) throw error;
  return (data ?? []).map((d) => d.signedUrl).filter(Boolean) as string[];
}

// ---------------------------------------------------------------------------
// analyze
// ---------------------------------------------------------------------------
async function analyze(req: Request, userId: string, businessId: string, body: Record<string, unknown>) {
  await rateLimit(`ai-analyze:${userId}`, 10, 600);
  const db = adminClient();
  const creative = await loadCreative(businessId, body.creative_id);

  // Plan limit: AI analyses per month
  const { data: limits } = await db.rpc("get_plan_limits", { p_business_id: businessId });
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
  const { count } = await db.from("ai_analysis").select("id", { count: "exact", head: true })
    .eq("business_id", businessId).gte("created_at", monthStart);
  const limit = Number(limits?.ai_analyses ?? 0);
  if (limit && (count ?? 0) >= limit) throw new HttpError(402, "AI analysis limit reached", "plan_limit_ai_analyses");

  // Which images does the AI see?
  let framePaths: string[] = [];
  if (creative.media_type === "video") {
    const prefix = `${businessId}/frames/${creative.id}/`;
    framePaths = Array.isArray(body.frame_paths) ? (body.frame_paths as unknown[]).filter((p): p is string =>
      typeof p === "string" && p.startsWith(prefix) && /^[0-9a-f-]+\/frames\/[0-9a-f-]+\/[\w-]+\.jpg$/i.test(p)).slice(0, 8) : [];
    if (!framePaths.length) throw new HttpError(400, "Video frames are required", "frames_required");
  }
  const imagePaths = creative.media_type === "video" ? framePaths : [creative.storage_path];

  const locale = await userLocale(userId);
  const cfg = aiConfig();
  const { data: row, error: insErr } = await db.from("ai_analysis").insert({
    business_id: businessId, creative_id: creative.id, model: cfg.simulated ? "simulation" : cfg.model,
    status: "processing", frame_paths: framePaths, locale, is_simulated: cfg.simulated,
  }).select("id").single();
  if (insErr) throw insErr;
  await db.from("uploaded_creatives").update({ status: "analyzing" }).eq("id", creative.id);

  try {
    const { data: biz } = await db.from("businesses")
      .select("name, category, description, target_customers, country_code, city, website").eq("id", businessId).single();

    let result: Record<string, unknown>;
    let tokens = 0;
    if (cfg.simulated) {
      result = simulatedAnalysis(locale, creative.media_type);
    } else {
      const urls = await signedUrls(imagePaths);
      const out = await structuredCompletion<Record<string, unknown>>({
        schemaName: "creative_analysis",
        schema: ANALYSIS_SCHEMA,
        system: [
          "You are a senior performance-marketing creative strategist for Facebook and Instagram ads.",
          "Analyse ONLY what is visible in the provided images. For videos you receive still frames in time order; the first frame is the opening hook.",
          "You cannot hear audio. Never invent details you cannot see; when unsure, say so and lower `confidence`.",
          "Scores: each dimension 0-10, advertising_suitability.score 0-100.",
          "List possible Meta Advertising Standards risks factually (e.g. misleading claims, before/after imagery, personal attributes, restricted products). Do not speculate beyond the images.",
          "Never promise sales, conversions or results.",
          `Write every free-text field in ${LANG_NAME[locale]}.`,
        ].join("\n"),
        userText: JSON.stringify({
          business: biz,
          creative: {
            type: creative.media_type,
            file_name: creative.file_name,
            width: creative.width,
            height: creative.height,
            duration_seconds: creative.duration_seconds,
            frames_provided: urls.length,
          },
        }),
        imageUrls: urls,
      });
      result = out.data;
      tokens = out.tokens;
    }

    const suitability = Math.max(0, Math.min(100, Math.round(Number((result.advertising_suitability as { score?: number })?.score) || 0)));
    const { data: saved, error: upErr } = await db.from("ai_analysis").update({
      status: "completed", result, suitability_score: suitability, tokens_used: tokens,
    }).eq("id", row.id).select("*").single();
    if (upErr) throw upErr;
    await db.from("uploaded_creatives").update({ status: "analyzed" }).eq("id", creative.id);
    await audit({ actorId: userId, actorType: "ai", businessId, action: "ai.creative_analyzed", entityType: "ai_analysis", entityId: row.id, req, metadata: { simulated: cfg.simulated, tokens } });
    return json(req, { analysis: saved });
  } catch (err) {
    await db.from("ai_analysis").update({ status: "failed", error_message: (err as Error).message?.slice(0, 500) }).eq("id", row.id);
    await db.from("uploaded_creatives").update({ status: "failed" }).eq("id", creative.id);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// recommend
// ---------------------------------------------------------------------------
async function recommend(req: Request, userId: string, businessId: string, body: Record<string, unknown>) {
  await rateLimit(`ai-recommend:${userId}`, 15, 600);
  const db = adminClient();
  const creative = await loadCreative(businessId, body.creative_id);
  if (typeof body.analysis_id !== "string" || !UUID_RE.test(body.analysis_id)) throw new HttpError(400, "Invalid analysis_id", "validation_error");

  const { data: analysis } = await db.from("ai_analysis").select("id, result, status, is_simulated")
    .eq("id", body.analysis_id).eq("business_id", businessId).eq("creative_id", creative.id).maybeSingle();
  if (!analysis || analysis.status !== "completed") throw new HttpError(409, "Analyze the creative first", "analysis_required");

  const raw = (body.input ?? {}) as Record<string, unknown>;
  const input: WizardInput & { ad_language: "en" | "ar" } = {
    goal: raw.goal === "awareness" ? "awareness" : "traffic",
    destination_url: String(raw.destination_url ?? "").trim(),
    country_codes: Array.isArray(raw.country_codes) ? (raw.country_codes as unknown[]).map((c) => String(c).toUpperCase().trim()) : [],
    city: typeof raw.city === "string" && raw.city.trim() ? raw.city.trim() : undefined,
    cities: Array.isArray(raw.cities) ? (raw.cities as unknown[]).map((c) => String(c).trim()).filter(Boolean).slice(0, 10) : [],
    age_min: Number.isInteger(raw.age_min) ? raw.age_min as number : null,
    age_max: Number.isInteger(raw.age_max) ? raw.age_max as number : null,
    max_daily_budget: Number(raw.max_daily_budget),
    duration_days: Number(raw.duration_days),
    notes: typeof raw.notes === "string" ? raw.notes.slice(0, 1000) : undefined,
    ad_language: raw.ad_language === "ar" ? "ar" : "en",
  };

  const { data: rules } = await db.from("optimization_rules")
    .select("currency, max_daily_budget_cents, max_lifetime_budget_cents, max_monthly_spend_cents")
    .eq("business_id", businessId).single();
  const inputErrors = validateWizardInput(input, rules as RulesRow);
  if (inputErrors.length) throw new HttpError(400, "Please correct the highlighted fields.", "input_invalid", { errors: inputErrors });

  const meta = await metaForBusiness(businessId);
  const locale = await userLocale(userId);
  const cfg = aiConfig();
  const { data: biz } = await db.from("businesses")
    .select("name, category, description, target_customers, country_code, city, website").eq("id", businessId).single();

  let ai: AiRecommendation;
  if (cfg.simulated) {
    ai = simulatedRecommendation(input, biz?.name ?? "Business");
  } else {
    const out = await structuredCompletion<AiRecommendation>({
      schemaName: "campaign_configuration",
      schema: RECOMMENDATION_SCHEMA,
      system: [
        "You configure Facebook and Instagram ad campaigns for small businesses.",
        "Choose ONLY from the enumerated values in the schema.",
        `The objective is fixed by the customer: ${input.goal === "awareness" ? "OUTCOME_AWARENESS" : "OUTCOME_TRAFFIC"}.`,
        `Budget currency is ${rules!.currency}. daily_budget must be <= ${input.max_daily_budget} and duration_days <= ${input.duration_days}. Never exceed them; prefer the full amounts unless a smaller budget is clearly better.`,
        "If the business advertises housing, employment, credit/financial products, or social issues/elections/politics, set special_ad_category accordingly.",
        "If important information is missing or contradictory (e.g. the destination URL does not match the product), set status to needs_clarification and ask up to 3 short questions.",
        "interest_keywords: short, common English terms that exist as Facebook interests. They are verified against Meta's catalog; unverifiable ones are discarded, so never invent IDs.",
        "Ages: use 18-65 unless the product clearly suits a narrower range.",
        `Write primary_text, headline and description in ${LANG_NAME[input.ad_language]}. Write audience_strategy, rationale and clarification_questions in ${LANG_NAME[locale]}.`,
        "Ad copy must be truthful, must not imply knowledge of the viewer's personal attributes, and must not promise results.",
      ].join("\n"),
      userText: JSON.stringify({ business: biz, customer_input: input, creative_analysis: analysis.result }),
    });
    ai = out.data;
  }

  // Ground the AI in Meta's real catalog (never trust free-text targeting).
  const interests = await resolveInterests(meta.client, Array.isArray(ai.interest_keywords) ? ai.interest_keywords : []);
  const selectedCityNames = [...(input.cities ?? []), ...(input.city ? [input.city] : [])]
    .filter((value, index, all) => all.indexOf(value) === index);
  const resolvedCities = selectedCityNames.length
    ? await resolveCities(meta.client, selectedCityNames, input.country_codes)
    : [];

  const { config, errors, questions } = normalizeRecommendation(ai, input, rules as RulesRow, { interests, cities: resolvedCities }, cfg.simulated || meta.simulated);
  const status = errors.includes("special_category_unsupported") ? "rejected"
    : ai.status === "needs_clarification" || errors.includes("city_not_found") ? "needs_clarification"
    : errors.length ? "rejected"
    : "validated";

  const { data: saved, error } = await db.from("ai_campaign_recommendations").insert({
    business_id: businessId,
    creative_id: creative.id,
    analysis_id: analysis.id,
    model: cfg.simulated ? "simulation" : cfg.model,
    input,
    recommendation: config,
    validation_errors: errors,
    clarification_questions: status === "needs_clarification" ? questions : [],
    status,
    is_simulated: cfg.simulated || meta.simulated,
  }).select("*").single();
  if (error) throw error;

  await audit({ actorId: userId, actorType: "ai", businessId, action: "ai.campaign_recommended", entityType: "ai_campaign_recommendation", entityId: saved.id, req, metadata: { status, errors } });
  return json(req, { recommendation: saved });
}

// ---------------------------------------------------------------------------
// translate
// ---------------------------------------------------------------------------
async function translateAnalysis(req: Request, userId: string, businessId: string, body: Record<string, unknown>) {
  await rateLimit(`ai-translate:${userId}`, 15, 600);
  const db = adminClient();
  const analysisId = body.analysis_id;
  if (typeof analysisId !== "string" || !UUID_RE.test(analysisId)) throw new HttpError(400, "Invalid analysis_id", "validation_error");

  const target = body.language === "ar" ? "ar" : "en";
  const { data: analysis, error } = await db.from("ai_analysis")
    .select("id, result, status, locale")
    .eq("id", analysisId).eq("business_id", businessId).maybeSingle();
  if (error) throw error;
  if (!analysis || analysis.status !== "completed" || !analysis.result) throw new HttpError(409, "Analyze the creative first", "analysis_required");
  if (analysis.locale === target && analysis.result) return json(req, { analysis });

  const cfg = aiConfig();
  if (cfg.simulated) {
    const result = { ...analysis.result, simulated: true };
    const { data: saved, error: upErr } = await db.from("ai_analysis")
      .update({ result, locale: target }).eq("id", analysis.id).select("*").single();
    if (upErr) throw upErr;
    return json(req, { analysis: saved });
  }

  const out = await structuredCompletion<Record<string, unknown>>({
    schemaName: "translated_creative_analysis",
    schema: ANALYSIS_SCHEMA,
    system: `Translate every human-readable text in this JSON into ${LANG_NAME[target]}. Preserve numbers, booleans, enum values, keys, verdict values, and policy-risk structure exactly unless they are human-readable labels. Use natural ${LANG_NAME[target]}.`,
    userText: JSON.stringify(analysis.result),
  });

  const { data: saved, error: upErr } = await db.from("ai_analysis")
    .update({ result: out.data, locale: target }).eq("id", analysis.id).select("*").single();
  if (upErr) throw upErr;
  await audit({ actorId: userId, actorType: "ai", businessId, action: "ai.analysis_translated", entityType: "ai_analysis", entityId: analysis.id, req, metadata: { target } });
  return json(req, { analysis: saved });
}

// ---------------------------------------------------------------------------
// locations
// ---------------------------------------------------------------------------
async function locations(req: Request, businessId: string, body: Record<string, unknown>) {
  const countryCode = typeof body.country_code === "string" ? body.country_code.trim().toUpperCase() : "";
  const q = typeof body.q === "string" ? body.q.trim().slice(0, 80) : "";
  if (!/^[A-Z]{2}$/.test(countryCode)) throw new HttpError(400, "Invalid country_code", "validation_error");
  if (q.length < 2) {
    const meta = await metaForBusiness(businessId);
    const res = await meta.client.get<{ data: { key: string; name: string; type: string; country_code: string }[] }>("search", {
      type: "adgeolocation", q: countryCode, location_types: ["city"], country_code: countryCode, limit: 20,
    });
    const cities = (res.data ?? [])
      .filter((item) => item.type === "city" && item.country_code === countryCode)
      .map((item) => ({ key: String(item.key), name: item.name }))
      .slice(0, 10);
    return json(req, { cities });
  }
  const meta = await metaForBusiness(businessId);
  const res = await meta.client.get<{ data: { key: string; name: string; type: string; country_code: string }[] }>("search", {
    type: "adgeolocation", q, location_types: ["city"], country_code: countryCode, limit: 20,
  });
  const cities = (res.data ?? [])
    .filter((item) => item.type === "city" && item.country_code === countryCode)
    .map((item) => ({ key: String(item.key), name: item.name }))
    .slice(0, 20);
  return json(req, { cities });
}

// ---------------------------------------------------------------------------
// Simulation fixtures (AI_SIMULATION=true) — labelled as simulated in the UI
// ---------------------------------------------------------------------------
function simulatedAnalysis(locale: "en" | "ar", mediaType: string): Record<string, unknown> {
  const ar = locale === "ar";
  const t = (en: string, a: string) => (ar ? a : en);
  return {
    simulated: true,
    summary: t(
      `Simulated analysis of this ${mediaType}. Configure OPENAI_API_KEY and set AI_SIMULATION=false for a real AI review.`,
      `تحليل تجريبي (محاكاة) لهذا ${mediaType === "video" ? "الفيديو" : "التصميم"}. أضف OPENAI_API_KEY واضبط AI_SIMULATION=false للحصول على مراجعة حقيقية.`,
    ),
    main_subject: t("Product shown in use", "المنتج أثناء الاستخدام"),
    products_or_services: [t("Main product", "المنتج الرئيسي")],
    promotional_message: t("Highlights the product's main benefit", "يبرز الفائدة الرئيسية للمنتج"),
    opening_hook: { score: 6, assessment: t("Clear subject, but the first second could be more striking.", "الموضوع واضح، لكن الثانية الأولى يمكن أن تكون أكثر جذبًا.") },
    visual_quality: { score: 7, assessment: t("Sharp and well lit.", "واضح وإضاءته جيدة.") },
    visual_appeal: { score: 7, assessment: t("Pleasant colours that fit the brand.", "ألوان جذابة تناسب العلامة التجارية.") },
    composition: { score: 6, assessment: t("Subject is centred; leave room for captions.", "الموضوع في المنتصف؛ اترك مساحة للنصوص.") },
    call_to_action: { present: false, assessment: t("No explicit call to action is visible.", "لا توجد دعوة واضحة لاتخاذ إجراء.") },
    advertising_suitability: {
      score: 72, verdict: "needs_improvement",
      reasons: [t("Good product visibility", "المنتج ظاهر بوضوح"), t("Add a clear offer or call to action", "أضف عرضًا أو دعوة واضحة لاتخاذ إجراء")],
    },
    policy_risks: [],
    improvements: [
      t("Show the product in the first second.", "اعرض المنتج في الثانية الأولى."),
      t("Add short captions for viewers watching without sound.", "أضف ترجمة نصية قصيرة لمن يشاهد بدون صوت."),
      t("End with a clear call to action.", "اختم بدعوة واضحة لاتخاذ إجراء."),
    ],
    on_screen_text: "",
    confidence: 0.5,
  };
}

function simulatedRecommendation(input: WizardInput & { ad_language: "en" | "ar" }, businessName: string): AiRecommendation {
  const ar = input.ad_language === "ar";
  return {
    status: "ok",
    clarification_questions: [],
    special_ad_category: "none",
    campaign_name: `${businessName} – ${input.goal === "awareness" ? "Awareness" : "Traffic"} (simulated)`,
    objective: input.goal === "awareness" ? "OUTCOME_AWARENESS" : "OUTCOME_TRAFFIC",
    optimization_goal: input.goal === "awareness" ? "REACH" : "LINK_CLICKS",
    audience_strategy: "Simulated: adults in the selected area interested in the product category.",
    age_min: input.age_min ?? 21,
    age_max: input.age_max ?? 55,
    gender: "all",
    interest_keywords: ["Shopping", "Home decor"],
    placement_strategy: "advantage_plus",
    daily_budget: input.max_daily_budget,
    duration_days: input.duration_days,
    primary_text: ar ? `اكتشف ${businessName} اليوم — جودة تستحقها.` : `Discover ${businessName} today — quality you deserve.`,
    headline: ar ? "تسوّق الآن" : "Shop the collection",
    description: ar ? "توصيل سريع" : "Fast delivery",
    call_to_action: input.goal === "awareness" ? "LEARN_MORE" : "SHOP_NOW",
    rationale: "Simulated recommendation for development. No AI model was called.",
  };
}

// ---------------------------------------------------------------------------
// import_public_video
// ---------------------------------------------------------------------------
async function importPublicVideo(req: Request, userId: string, businessId: string, body: Record<string, unknown>) {
  const rawUrl = typeof body.video_url === "string" ? body.video_url.trim() : "";
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new HttpError(400, "Enter a valid public HTTPS video URL", "validation_error"); }
  if (url.protocol !== "https:" || !url.hostname || /^((127\.)|(10\.)|(169\.254)|(192\.168)|(172\.(1[6-9]|2[0-9]|3[0-1])\.))/i.test(url.hostname)) {
    throw new HttpError(400, "Only public HTTPS video URLs are allowed", "validation_error");
  }

  url = await resolvePublicVideoUrl(url);
  if (url.protocol !== "https:" || /^((127\.)|(10\.)|(169\.254)|(192\.168)|(172\.(1[6-9]|2[0-9]|3[0-1])\.))/i.test(url.hostname)) {
    throw new HttpError(400, "The resolved video URL is not public HTTPS", "video_url_invalid");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  let downloaded: Response;
  try {
    downloaded = await fetch(url, { redirect: "follow", signal: controller.signal });
  } catch {
    throw new HttpError(502, "Could not download the public video", "network");
  } finally {
    clearTimeout(timer);
  }
  if (!downloaded.ok) throw new HttpError(502, "The public video URL returned an error", "network");

  const contentType = (downloaded.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("video/") && contentType !== "application/octet-stream") {
    throw new HttpError(415, "The URL must point to a public video or a public Instagram/Facebook share link", "video_url_invalid");
  }
  const length = Number(downloaded.headers.get("content-length") ?? 0);
  if (length > 524288000) throw new HttpError(413, "The video is larger than 500 MB", "video_url_too_large");

  const bytes = new Uint8Array(await downloaded.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, "The video URL returned an empty file", "video_url_invalid");
  if (bytes.length > 524288000) throw new HttpError(413, "The video is larger than 500 MB", "video_url_too_large");

  const db = adminClient();
  const ext = contentType.includes("quicktime") ? "mov" : contentType.includes("webm") ? "webm" : contentType.includes("m4v") ? "m4v" : contentType.includes("x-msvideo") ? "avi" : "mp4";
  const mime = contentType === "application/octet-stream" ? "video/mp4" : contentType;
  const path = `${businessId}/${crypto.randomUUID()}.${ext}`;
  const { error: uploadError } = await db.storage.from(BUCKET).upload(path, bytes, {
    contentType: mime,
    cacheControl: "3600",
    upsert: false,
  });
  if (uploadError) throw uploadError;

  const nameUrl = new URL(downloaded.url || url.href);
  const name = nameUrl.pathname.split("/").filter(Boolean).pop() || `public-video.${ext}`;
  const { data: row, error } = await db.from("uploaded_creatives").insert({
    business_id: businessId,
    uploaded_by: userId,
    storage_path: path,
    file_name: name.slice(0, 200),
    mime_type: mime,
    media_type: "video",
    file_size_bytes: bytes.length,
  }).select().single();
  if (error) {
    await db.storage.from(BUCKET).remove([path]);
    throw error;
  }
  await audit({ actorId: userId, actorType: "user", businessId, action: "creative.imported_public_url", entityType: "uploaded_creative", entityId: row.id, req, metadata: { source_host: url.hostname, bytes: bytes.length } });
  return json(req, { creative: row });
}

// ---------------------------------------------------------------------------
// Social video URL resolver — for Instagram and Facebook share/profile links
// ---------------------------------------------------------------------------
async function resolvePublicVideoUrl(url: URL): Promise<URL> {
  const host = url.hostname.toLowerCase();
  const isInstagram = ["www.instagram.com", "instagram.com"].includes(host);
  const isFacebook = ["www.facebook.com", "facebook.com", "fb.watch"].includes(host);
  if (!isInstagram && !isFacebook) return url;

  let finalUrl = url;
  const initial = await fetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; AIAdsManager/1.0)",
      "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
    },
  });
  if (!initial.ok) throw new HttpError(502, "Could not open the public social video link", "video_url_invalid");

  const initialType = (initial.headers.get("content-type") ?? "").toLowerCase();
  if (initialType.startsWith("video/") || initialType === "application/octet-stream") {
    return new URL(initial.url || url.href);
  }

  try { finalUrl = new URL(initial.url || url.href); } catch { /* keep original */ }

  let html = await initial.text();

  if (isInstagram) {
    const reelMatch = finalUrl.pathname.match(/\/(?:reel|p|tv)\/([A-Za-z0-9_-]+)/i);
    const embedPaths = reelMatch
      ? [`/reel/${reelMatch[1]}/embed/captioned/`, `/p/${reelMatch[1]}/embed/captioned/`, `/reel/${reelMatch[1]}/embed/`, `/p/${reelMatch[1]}/embed/`]
      : ["/embed/", "/embed/captioned/"];

    for (const path of embedPaths) {
      const embedUrl = new URL(path, finalUrl.origin);
      const embedRes = await fetch(embedUrl, {
        redirect: "follow",
        headers: { "User-Agent": "Mozilla/5.0 (compatible; AIAdsManager/1.0)", "Accept": "text/html,*/*;q=0.8" },
      });
      if (!embedRes.ok) continue;
      const embedHtml = await embedRes.text();
      if (embedHtml.length > html.length) html += `\n${embedHtml}`;

      const videoMatch = embedHtml.match(/<video[^>]+src=["']([^"']+)/i);
      if (videoMatch?.[1]) {
        const decoded = videoMatch[1].replaceAll("&amp;", "&").replaceAll("\\u0026", "&").replaceAll("\\/", "/");
        try { return new URL(decoded); } catch { /* continue */ }
      }
    }
  }

  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:video|og:video:url|og:video:secure_url|twitter:player:stream)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:video|og:video:url|og:video:secure_url|twitter:player:stream)["']/i,
    /["'](?:video_url|src)["']\s*:\s*["'](https[^"']+)["']/i,
    /["'](?:video_url|src)["']\s*:\s*["']([^"']*(?:cdninstagram|fbcdn)[^"']+)["']/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (!match?.[1]) continue;
    const decoded = match[1].replaceAll("&amp;", "&").replaceAll("\\u0026", "&").replaceAll("\\u002F", "/").replaceAll("\\/", "/");
    try { return new URL(decoded); } catch { /* continue */ }
  }

  throw new HttpError(422,
    "This public Instagram/Facebook share link does not expose a direct downloadable video. Download the public video or export a direct public MP4/WebM/MOV URL, or upload the file.",
    "public_share_link_unsupported");
}
