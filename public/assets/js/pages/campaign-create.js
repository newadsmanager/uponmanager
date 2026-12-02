// campaign-create.js — 4-step wizard: creative → goal & budget → AI plan → launch.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { CONFIG } from '../config.js';
import { callFunction } from '../api.js';
import { getLang } from '../i18n.js';
import { renderAnalysis, runAnalysis } from '../analysis-view.js';
import { money } from '../campaigns.js';
import {
  $, $$, errorMessage, escapeHtml, formatMoney, liveClearErrors, safeUrl, setFieldError, setLoading, t, toast, validateForm, withSection,
} from '../ui.js';


const CTAS = ['LEARN_MORE', 'SHOP_NOW', 'SIGN_UP', 'CONTACT_US', 'ORDER_NOW', 'GET_OFFER', 'SUBSCRIBE', 'APPLY_NOW', 'DOWNLOAD'];
const COUNTRY_CODES = ['AF','AL','DZ','AR','AU','AT','BH','BD','BE','BO','BR','BG','CA','CL','CN','CO','CR','HR','CY','CZ','DK','EG','EE','FI','FR','DE','GH','GR','HK','HU','IN','ID','IQ','IE','IL','IT','JP','JO','KE','KW','LB','LY','MY','MX','MA','NL','NZ','NG','NO','OM','PK','PS','PE','PH','PL','PT','QA','RO','RU','SA','RS','SG','ZA','KR','ES','SE','CH','SY','TW','TH','TN','TR','AE','UA','GB','US','UY','VN','YE'];
const TOP_CITIES = {
  IQ:['Baghdad','Mosul','Basra','Erbil','Sulaymaniyah','Kirkuk','Najaf','Karbala','Nasiriyah','Ramadi'],
  AE:['Dubai','Abu Dhabi','Sharjah','Ajman','Al Ain','Ras Al Khaimah','Fujairah','Umm Al Quwain','Khor Fakkan','Kalba'],
  SA:['Riyadh','Jeddah','Mecca','Medina','Dammam','Khobar','Taif','Tabuk','Abha','Buraidah'],
  JO:['Amman','Zarqa','Irbid','Aqaba','Russeifa','Madaba','Salt','Jerash','Ajloun','Karak'],
  KW:['Kuwait City','Al Jahra','Hawalli','Farwaniya','Mangaf','Fahaheel','Sabah Al Salem','Ahmadi','Jaber Al Ali','Salmiya'],
  EG:['Cairo','Alexandria','Giza','Shubra El Kheima','Port Said','Suez','Luxor','Aswan','Mansoura','Tanta'],
  LB:['Beirut','Tripoli','Sidon','Zahle','Tyre','Jounieh','Byblos','Baalbek','Nabatieh','Baakleen'],
  SY:['Damascus','Aleppo','Homs','Latakia','Hama','Tartus','Raqqa','Deir ez-Zor','Daraa','Idlib'],
  PS:['Ramallah','Gaza','Hebron','Nablus','Jericho','Bethlehem','Qalqilya','Jenin','Tulkarm','Rafah'],
  US:['New York','Los Angeles','Chicago','Houston','Phoenix','Philadelphia','San Antonio','San Diego','Dallas','San Jose'],
  GB:['London','Manchester','Birmingham','Leeds','Glasgow','Liverpool','Bristol','Edinburgh','Cardiff','Belfast'],
  DE:['Berlin','Hamburg','Munich','Cologne','Frankfurt','Stuttgart','Dusseldorf','Leipzig','Dortmund','Nuremberg'],
  FR:['Paris','Marseille','Lyon','Toulouse','Nice','Nantes','Montpellier','Strasbourg','Bordeaux','Lille'],
  TR:['Istanbul','Ankara','Izmir','Bursa','Antalya','Adana','Gaziantep','Konya','Kayseri','Mersin'],
};

async function init(ctx) {
  const businessId = ctx.business.id;
  const state = { step: 1, creative: null, analysis: null, recommendation: null, rules: null, usage: null, signedUrl: null };

  // ---------- data needed by several steps ----------
  const [{ data: rules }, { data: usage }, { data: conns }] = await Promise.all([
    supabase.from('optimization_rules').select('*').eq('business_id', businessId).single(),
    supabase.rpc('get_business_usage', { p_business_id: businessId }),
    supabase.from('meta_connections').select('is_simulated, status').eq('business_id', businessId),
  ]);
  state.rules = rules;
  state.usage = usage;
  $('#sim-note').hidden = !(conns ?? []).some((c) => c.is_simulated);

  // ---------- stepper ----------
  function go(step) {
    state.step = step;
    $$('[data-panel]').forEach((p) => { p.hidden = Number(p.dataset.panel) !== step; });
    $$('#stepper li').forEach((li) => {
      const n = Number(li.dataset.step);
      li.classList.toggle('done', n < step);
      if (n === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    $('#main').focus();
    window.scrollTo({ top: 0 });
  }
  $$('[data-back]').forEach((b) => b.addEventListener('click', () => go(Number(b.dataset.back))));
  go(1);

  // =====================================================================
  // Step 1 — creative & analysis
  // =====================================================================
  const picker = $('#creative-picker');
  const analysisBox = $('#analysis-box');
  const next1 = $('#to-step-2');
  let creatives = [];

  await withSection(picker, async () => {
    const { data, error } = await supabase.from('uploaded_creatives')
      .select('id, storage_path, file_name, media_type, status').eq('business_id', businessId)
      .eq('is_archived', false).order('created_at', { ascending: false }).limit(40);
    if (error) throw error;
    creatives = data;
    if (!data.length) {
      picker.innerHTML = `<div class="empty"><p>${escapeHtml(t('analysis.noCreatives'))}</p>
        <a class="btn btn-secondary btn-sm" href="/dashboard/creative-library.html">${escapeHtml(t('analysis.goLibrary'))}</a></div>`;
      return;
    }
    const { data: signed } = await supabase.storage.from(CONFIG.STORAGE_BUCKET)
      .createSignedUrls(data.map((c) => c.storage_path), 3600);
    const urls = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
    picker.innerHTML = `<div class="pick-grid" role="radiogroup" aria-label="${escapeHtml(t('analysis.pickCreative'))}">${data.map((c) => {
      const url = safeUrl(urls.get(c.storage_path) || '');
      const media = !url ? '' : c.media_type === 'video'
        ? `<video src="${escapeHtml(url)}" muted playsinline preload="metadata"></video>`
        : `<img src="${escapeHtml(url)}" alt="" loading="lazy">`;
      return `<label class="pick"><input type="radio" name="creative" value="${c.id}">
        <div class="creative-media">${media}</div>
        <div class="pick-body"><strong>${escapeHtml(c.file_name)}</strong>${escapeHtml(t(`creatives.status.${c.status}`))}</div></label>`;
    }).join('')}</div>`;
    state.urls = urls;
    const pre = new URLSearchParams(location.search).get('creative');
    const first = data.find((c) => c.id === pre);
    if (first) { picker.querySelector(`input[value="${first.id}"]`).checked = true; selectCreative(first.id); }
  });

  picker.addEventListener('change', (e) => { if (e.target.name === 'creative') selectCreative(e.target.value); });

  async function selectCreative(id) {
    state.creative = creatives.find((c) => c.id === id);
    state.analysis = null;
    next1.disabled = true;
    await withSection(analysisBox, async () => {
      const { data, error } = await supabase.from('ai_analysis').select('*').eq('creative_id', id)
        .eq('status', 'completed').order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      showAnalysis(data);
    });
  }

  function showAnalysis(analysis) {
    state.analysis = analysis;
    next1.disabled = !analysis;
    analysisBox.innerHTML = analysis
      ? `<div class="card"><div class="card-body">${renderAnalysis(analysis, { compact: true })}
          <a class="subtle" href="/dashboard/ai-analysis.html?creative=${state.creative.id}">${escapeHtml(t('analysis.report'))} →</a></div></div>`
      : `<div class="alert alert-info"><p>${escapeHtml(t('wizard.needAnalysis'))}</p>
          <button type="button" class="btn btn-primary btn-sm" id="analyze-now">${escapeHtml(t('analysis.analyze'))}</button></div>`;
    $('#analyze-now')?.addEventListener('click', analyzeNow);
  }

  async function analyzeNow(e) {
    setLoading(e.currentTarget, true);
    try {
      const analysis = await runAnalysis({
        creative: state.creative, businessId,
        onStage: (key, r) => {
          analysisBox.innerHTML = `<div class="loading-block"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(t(key))}${r !== undefined ? ` ${Math.round(r * 100)}%` : ''}</span></div>`;
        },
      });
      showAnalysis(analysis);
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
      showAnalysis(null);
    }
  }

  next1.addEventListener('click', () => go(2));

  // =====================================================================
  // Step 2 — goal & budget
  // =====================================================================
  const form = $('#goal-form');
  liveClearErrors(form);
  const cur = rules.currency;
  $$('[data-currency]').forEach((el) => { el.textContent = cur; });
  form.destination_url.value = ctx.business.website?.startsWith('https://') ? ctx.business.website : '';

  const countryPicker = $('#country-picker');
  const countryChips = $('#country-chips');

  const loadMainCities = async (countryCode) => {
    const cities = TOP_CITIES[countryCode];
    if (cities?.length) {
      form.city.innerHTML = cities.map((city) => `<option value="${escapeHtml(city)}">${escapeHtml(city)}</option>`).join('');
      return;
    }
    try {
      const { cities: metaCities } = await callFunction('ai-analysis', { action: 'locations', country_code: countryCode });
      form.city.innerHTML = (metaCities ?? []).slice(0, 10).map((city) =>
        `<option value="${escapeHtml(city.name)}">${escapeHtml(city.name)}</option>`
      ).join('');
    } catch (err) {
      form.city.innerHTML = '';
    }
  };

  const updateLocationControls = () => {
    const countries = parseCountries();
    const oneCountry = countries.length === 1;
    form.city.disabled = !oneCountry;
    if (!oneCountry) {
      form.city.innerHTML = '';
    } else {
      loadMainCities(countries[0]);
    }
  };

  form.city.addEventListener('change', () => {
    const selected = [...form.city.selectedOptions];
    if (selected.length > 10) {
      selected.slice(10).forEach((option) => { option.selected = false; });
      toast(t('wizard.cityLimit'), 'warning', 5000);
    }
  });

  const countryName = (code) => {
    try { return new Intl.DisplayNames([getLang()], { type: 'region' }).of(code) || code; }
    catch { return code; }
  };

  form.countries.innerHTML = COUNTRY_CODES.map((code) =>
    `<option value="${code}">${escapeHtml(countryName(code))} (${code})</option>`
  ).join('');
  countryPicker.innerHTML = `<option value="">Select a country…</option>` + COUNTRY_CODES.map((code) =>
    `<option value="${code}">${escapeHtml(countryName(code))} (${code})</option>`
  ).join('');

  const parseCountries = () => [...form.countries.selectedOptions].map((option) => option.value).slice(0, 5);
  const getSelectedCities = () => [...form.city.selectedOptions].map((option) => option.value);

  const renderCountryChips = () => {
    countryChips.innerHTML = parseCountries().map((code) =>
      `<span class="badge"><span class="ltr">${escapeHtml(countryName(code))} (${code})</span><button type="button" class="chip-remove" data-country="${code}" aria-label="Remove ${escapeHtml(code)}">×</button></span>`
    ).join('');
  };

  const addCountry = (code) => {
    if (!code || parseCountries().length >= 5 || parseCountries().includes(code)) return;
    const option = form.countries.querySelector(`option[value="${code}"]`);
    if (option) option.selected = true;
    renderCountryChips();
    updateLocationControls();
  };

  countryPicker.addEventListener('change', () => {
    addCountry(countryPicker.value);
    countryPicker.value = '';
  });
  countryChips.addEventListener('click', (e) => {
    const remove = e.target.closest('[data-country]');
    if (!remove) return;
    const option = form.countries.querySelector(`option[value="${remove.dataset.country}"]`);
    if (option) option.selected = false;
    renderCountryChips();
    updateLocationControls();
  });

  if (ctx.business.country_code && COUNTRY_CODES.includes(ctx.business.country_code)) {
    addCountry(ctx.business.country_code);
  }

  updateLocationControls();
  renderCountryChips();

  const FIELD_FOR = {
    destination_url_invalid: 'destination_url', countries_required: 'countries', too_many_countries: 'countries',
    country_invalid: 'countries', duration_invalid: 'duration_days', budget_invalid: 'max_daily_budget',
    budget_above_daily_cap: 'max_daily_budget', age_invalid: 'age_min', city_invalid: 'city', notes_too_long: 'notes',
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const valid = validateForm(form, {
      countries: (v) => {
        const list = parseCountries();
        if (!list.length) return t('wizard.err.countries_required');
        if (list.length > 5) return t('wizard.err.too_many_countries');
        return list.every((c) => /^[A-Z]{2}$/.test(c)) ? '' : t('wizard.err.country_invalid');
      },
      max_daily_budget: (v) => (rules.max_daily_budget_cents && Math.round(Number(v) * 100) > rules.max_daily_budget_cents ? t('wizard.err.budget_above_daily_cap') : ''),
      age_max: (v, f) => (v && f.age_min.value && Number(f.age_min.value) > Number(v) ? t('wizard.err.age_invalid') : ''),
    });
    if (!valid) return;

    const btn = $('#generate-btn');
    setLoading(btn, true);
    const plan = $('#plan');
    const intVal = (v) => (v === '' ? null : Number(v));
    const input = {
      goal: form.goal.value,
      destination_url: form.destination_url.value.trim(),
      country_codes: parseCountries(),
      cities: parseCountries().length === 1 ? getSelectedCities() : [],
      age_min: intVal(form.age_min.value),
      age_max: intVal(form.age_max.value),
      max_daily_budget: Number(form.max_daily_budget.value),
      duration_days: Number(form.duration_days.value),
      ad_language: form.ad_language.value,
      notes: form.notes.value.trim() || undefined,
    };
    go(3);
    plan.innerHTML = `<div class="loading-block"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(t('wizard.generating'))}</span></div>`;
    try {
      const { recommendation } = await callFunction('ai-analysis', {
        action: 'recommend', creative_id: state.creative.id, analysis_id: state.analysis.id, input,
      });
      state.recommendation = recommendation;
      renderPlan();
    } catch (err) {
      if (err.code === 'input_invalid' && Array.isArray(err.details?.errors)) {
        go(2);
        for (const code of err.details.errors) {
          const field = form.elements[FIELD_FOR[code]];
          if (field) setFieldError(field, t(`wizard.err.${code}`));
        }
      } else {
        plan.innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(err))}</p></div>
          <div class="wizard-nav"><button type="button" class="btn btn-ghost" data-back2>${escapeHtml(t('wizard.back'))}</button></div>`;
        plan.querySelector('[data-back2]').addEventListener('click', () => go(2));
      }
    } finally {
      setLoading(btn, false);
    }
  });

  // =====================================================================
  // Step 3 — AI plan review
  // =====================================================================
  function renderPlan() {
    const rec = state.recommendation;
    const c = rec.recommendation;
    const plan = $('#plan');
    $('#plan-badges').innerHTML = rec.is_simulated ? `<span class="badge badge-sim">${escapeHtml(t('common.simulated'))}</span>` : '';
    const backBtn = `<button type="button" class="btn btn-ghost" data-back2>${escapeHtml(t('wizard.back'))}</button>`;

    if (rec.status !== 'validated') {
      const isClarify = rec.status === 'needs_clarification';
      plan.innerHTML = `<div class="alert ${isClarify ? 'alert-warning' : 'alert-danger'}"><div>
          <strong>${escapeHtml(t(isClarify ? 'wizard.clarifyTitle' : 'wizard.rejectedTitle'))}</strong>
          ${(rec.clarification_questions || []).length ? `<ul>${rec.clarification_questions.map((q) => `<li dir="auto">${escapeHtml(q)}</li>`).join('')}</ul>` : ''}
          ${(rec.validation_errors || []).length ? `<ul>${rec.validation_errors.map((code) => `<li>${escapeHtml(t(`wizard.err.${code}`))}</li>`).join('')}</ul>` : ''}
          ${isClarify ? `<p>${escapeHtml(t('wizard.clarifyLead'))}</p>` : ''}
        </div></div>
        <div class="wizard-nav">${backBtn}</div>`;
      plan.querySelector('[data-back2]').addEventListener('click', () => go(2));
      return;
    }

    const tg = c.targeting;
    const genderText = tg.genders?.[0] === 1 ? t('wizard.genderMale') : tg.genders?.[0] === 2 ? t('wizard.genderFemale') : t('wizard.genderAll');
    const location = tg.cities?.length ? tg.cities.map((x) => x.name).join(', ') : (tg.countries || []).join(', ');
    const placements = c.placements.mode === 'advantage_plus' ? t('wizard.placementsAuto') : c.placements.publisher_platforms.join(' + ');
    const ctaOptions = CTAS.map((v) => `<option value="${v}" ${v === c.creative.call_to_action ? 'selected' : ''}>${escapeHtml(t(`wizard.cta.${v}`))}</option>`).join('');

    plan.innerHTML = `
      <p class="muted">${escapeHtml(t('wizard.planLead'))}</p>
      <div class="grid grid-2">
        <div class="stack">
          <dl class="kv">
            <dt>${escapeHtml(t('wizard.objective'))}</dt><dd>${escapeHtml(t(`wizard.objectives.${c.objective}`))}</dd>
            <dt>${escapeHtml(t('wizard.optimization'))}</dt><dd>${escapeHtml(t(`wizard.goals.${c.optimization_goal}`))}</dd>
            <dt>${escapeHtml(t('wizard.location'))}</dt><dd class="ltr">${escapeHtml(location)}</dd>
            <dt>${escapeHtml(t('wizard.ages'))}</dt><dd class="ltr">${tg.age_min}–${tg.age_max}</dd>
            <dt>${escapeHtml(t('wizard.gender'))}</dt><dd>${escapeHtml(genderText)}</dd>
            <dt>${escapeHtml(t('wizard.interests'))}</dt><dd>${tg.interests?.length
              ? `<span class="chips">${tg.interests.map((i) => `<span class="badge">${escapeHtml(i.name)}</span>`).join('')}</span>`
              : escapeHtml(t('wizard.noInterests'))}</dd>
            <dt>${escapeHtml(t('wizard.placements'))}</dt><dd>${escapeHtml(placements)}</dd>
            <dt>${escapeHtml(t('wizard.dailyAvg'))}</dt><dd>${money(c.budget.daily_budget_cents, c.budget.currency)}</dd>
            <dt>${escapeHtml(t('wizard.days'))}</dt><dd>${c.budget.duration_days}</dd>
            <dt>${escapeHtml(t('wizard.maxTotal'))}</dt><dd><strong>${money(c.budget.lifetime_budget_cents, c.budget.currency)}</strong></dd>
          </dl>
          <p class="subtle">${escapeHtml(t('wizard.budgetNote'))}</p>
          <div class="report-section"><h3>${escapeHtml(t('wizard.audience'))}</h3><p dir="auto">${escapeHtml(c.audience_strategy)}</p></div>
          <div class="report-section"><h3>${escapeHtml(t('wizard.whyTitle'))}</h3><p dir="auto">${escapeHtml(c.rationale)}</p></div>
        </div>
        <form id="copy-form" novalidate>
          <div class="field"><label for="name">${escapeHtml(t('wizard.campaignName'))}</label>
            <input class="input" dir="auto" id="name" name="name" required maxlength="200" value="${escapeHtml(c.name)}"><span class="field-error" id="name-error"></span></div>
          <div class="field"><label for="primary_text">${escapeHtml(t('wizard.primaryText'))}</label>
            <textarea class="textarea" dir="auto" id="primary_text" name="primary_text" required maxlength="2200">${escapeHtml(c.creative.primary_text)}</textarea><span class="field-error" id="primary_text-error"></span></div>
          <div class="field"><label for="headline">${escapeHtml(t('wizard.headline'))}</label>
            <input class="input" dir="auto" id="headline" name="headline" required maxlength="255" value="${escapeHtml(c.creative.headline)}"><span class="field-error" id="headline-error"></span></div>
          <div class="field"><label for="description">${escapeHtml(t('wizard.description'))}</label>
            <input class="input" dir="auto" id="description" name="description" maxlength="255" value="${escapeHtml(c.creative.description)}"></div>
          <div class="field"><label for="call_to_action">${escapeHtml(t('wizard.callToAction'))}</label>
            <select class="select" id="call_to_action" name="call_to_action">${ctaOptions}</select></div>
          <div id="preview"></div>
        </form>
      </div>
      <div class="wizard-nav">${backBtn}<button type="button" class="btn btn-primary" id="to-step-4">${escapeHtml(t('wizard.next'))}</button></div>`;

    const copyForm = $('#copy-form');
    liveClearErrors(copyForm);
    const updatePreview = () => { $('#preview').innerHTML = adPreview(copyForm, c.creative.destination_url); };
    copyForm.addEventListener('input', updatePreview);
    updatePreview();
    plan.querySelector('[data-back2]').addEventListener('click', () => go(2));
    $('#to-step-4').addEventListener('click', () => {
      if (!validateForm(copyForm)) return;
      renderLaunch();
      go(4);
    });
  }

  function adPreview(f, link) {
    const url = safeUrl(state.urls?.get(state.creative.storage_path) || '');
    const media = !url ? '' : state.creative.media_type === 'video'
      ? `<video src="${escapeHtml(url)}" muted playsinline controls preload="metadata"></video>` : `<img src="${escapeHtml(url)}" alt="">`;
    let host = '';
    try { host = new URL(link).hostname.toUpperCase(); } catch { /* ignore */ }
    return `<div class="ad-preview" aria-hidden="true" style="margin-top:var(--space-4)">
      <div class="ad-head"><span class="avatar">${escapeHtml((ctx.business.name || 'A')[0])}</span>${escapeHtml(ctx.business.name || '')}</div>
      <div class="ad-text" dir="auto">${escapeHtml(f.primary_text.value)}</div>
      <div class="ad-media">${media}</div>
      <div class="ad-foot"><div><span class="ltr">${escapeHtml(host)}</span><strong dir="auto">${escapeHtml(f.headline.value)}</strong><span dir="auto">${escapeHtml(f.description.value)}</span></div>
        <span class="btn btn-secondary btn-sm">${escapeHtml(t(`wizard.cta.${f.call_to_action.value}`))}</span></div>
    </div>`;
  }

  // =====================================================================
  // Step 4 — launch
  // =====================================================================
  async function renderLaunch() {
    const box = $('#launch-fields');
    await withSection(box, async () => {
      const [acc, pages, igs] = await Promise.all([
        supabase.from('ad_accounts').select('id, name, meta_ad_account_id, currency, is_simulated, account_status, connection_id').eq('business_id', businessId).eq('is_selected', true).eq('account_status', 1),
        supabase.from('facebook_pages').select('id, name, connection_id').eq('business_id', businessId).eq('is_selected', true),
        supabase.from('instagram_accounts').select('id, username, page_id').eq('business_id', businessId),
      ]);
      for (const r of [acc, pages, igs]) if (r.error) throw r.error;
      if (!acc.data.length || !pages.data.length) {
        box.innerHTML = `<div class="alert alert-warning"><p>${escapeHtml(t('wizard.noAccounts'))}
          <a href="/dashboard/connected-accounts.html">${escapeHtml(t('nav.connectedAccounts'))}</a></p></div>`;
        $('#create-btn').disabled = true;
        return;
      }
      $('#create-btn').disabled = false;
      const opt = (rows, label) => rows.map((r) => `<option value="${r.id}">${escapeHtml(label(r))}</option>`).join('');
      const canPublish = Boolean(rules.autonomous_publishing_enabled && rules.publishing_acknowledged_at);
      box.innerHTML = `<div class="form-grid">
          <div class="field"><label for="ad_account_id">${escapeHtml(t('wizard.adAccount'))}</label>
            <select class="select" id="ad_account_id" name="ad_account_id">${opt(acc.data, (a) => `${a.name} (${a.currency})`)}</select></div>
          <div class="field"><label for="page_id">${escapeHtml(t('wizard.page'))}</label>
            <select class="select" id="page_id" name="page_id">${opt(pages.data, (p) => p.name)}</select></div>
          <div class="field"><label for="instagram_account_id">${escapeHtml(t('wizard.instagram'))}</label>
            <select class="select" id="instagram_account_id" name="instagram_account_id"></select></div>
        </div>
        ${canPublish
          ? `<label class="checkbox field"><input type="checkbox" id="publish" name="publish" checked><span>${escapeHtml(t('wizard.publishNow'))}</span></label>
             <p class="subtle">${escapeHtml(t('campaign.reviewNotice'))}</p>`
          : `<div class="alert alert-info"><p>${escapeHtml(t('wizard.publishOff'))} <a href="/dashboard/settings.html#automation">${escapeHtml(t('nav.settings'))}</a></p></div>`}
        <p>${t('wizard.totalCost', { amount: money(state.recommendation.recommendation.budget.lifetime_budget_cents, state.recommendation.recommendation.budget.currency) })}</p>`;

      const accountSel = $('#ad_account_id');
      const pageSel = $('#page_id');
      const igSel = $('#instagram_account_id');

      const fillIg = () => {
        const list = igs.data.filter((i) => i.page_id === pageSel.value);
        igSel.innerHTML = `<option value="">${escapeHtml(t('wizard.instagramNone'))}</option>`
          + list.map((i) => `<option value="${i.id}">@${escapeHtml(i.username || '')}</option>`).join('');
        if (list.length) igSel.value = list[0].id;
      };

      const fillPages = () => {
        const account = acc.data.find((a) => a.id === accountSel.value);
        const matchingPages = account
          ? pages.data.filter((p) => p.connection_id === account.connection_id)
          : [];
        pageSel.innerHTML = matchingPages.length
          ? opt(matchingPages, (p) => p.name)
          : `<option value="">${escapeHtml(t('wizard.noAccounts'))}</option>`;
        fillIg();
        $('#create-btn').disabled = !matchingPages.length;
      };

      accountSel.addEventListener('change', fillPages);
      pageSel.addEventListener('change', fillIg);
      fillPages();
    });
  }

  $('#launch-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#create-btn');
    setLoading(btn, true);
    const lf = e.currentTarget;
    const cf = $('#copy-form');
    try {
      const res = await callFunction('meta-campaigns', {
        action: 'create',
        recommendation_id: state.recommendation.id,
        ad_account_id: lf.ad_account_id.value,
        page_id: lf.page_id.value,
        instagram_account_id: lf.instagram_account_id.value || undefined,
        publish: Boolean(lf.publish?.checked),
        overrides: {
          name: cf.elements.name.value, primary_text: cf.primary_text.value, headline: cf.headline.value,
          description: cf.description.value, call_to_action: cf.call_to_action.value,
        },
      });
      if (res.pending === 'video_processing') toast(t('wizard.videoProcessing'), 'info', 10000);
      else if (res.published) toast(t('wizard.createdPublished'), 'success', 8000);
      else if (res.publish_blocked) toast(t('wizard.blocked', { reason: t(`errors.${res.publish_blocked}`) }), 'warning', 10000);
      else toast(t('wizard.created'), 'success');
      setTimeout(() => location.assign(`/dashboard/campaign-details.html?id=${encodeURIComponent(res.campaign.id)}`), 900);
    } catch (err) {
      toast(errorMessage(err), 'error', 10000);
      setLoading(btn, false);
    }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'campaign-create', title: t('wizard.title') });
if (ctx) init(ctx);
