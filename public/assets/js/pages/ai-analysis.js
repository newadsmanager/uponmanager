// ai-analysis.js — choose a creative, run AI analysis, read the report and history.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { CONFIG } from '../config.js';
import { renderAnalysis, runAnalysis } from '../analysis-view.js';
import { $, errorMessage, escapeHtml, formatDate, safeUrl, setLoading, t, toast, withSection } from '../ui.js';


function init(ctx) {
  const businessId = ctx.business.id;
  let creatives = [];
  let selected = null;

  const pickerEl = $('#creatives');
  const reportEl = $('#report');
  const analyzeBtn = $('#analyze-btn');

  withSection(pickerEl, async () => {
    const { data, error } = await supabase.from('uploaded_creatives')
      .select('id, storage_path, file_name, media_type, status, created_at')
      .eq('business_id', businessId).eq('is_archived', false).order('created_at', { ascending: false }).limit(40);
    if (error) throw error;
    creatives = data;
    if (!data.length) {
      pickerEl.innerHTML = `<div class="empty"><p>${escapeHtml(t('analysis.noCreatives'))}</p>
        <a class="btn btn-secondary btn-sm" href="/dashboard/creative-library.html">${escapeHtml(t('analysis.goLibrary'))}</a></div>`;
      reportEl.innerHTML = '';
      return;
    }
    const { data: signed } = await supabase.storage.from(CONFIG.STORAGE_BUCKET)
      .createSignedUrls(data.map((c) => c.storage_path), 3600);
    const thumb = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
    pickerEl.innerHTML = `<div class="pick-grid" role="radiogroup" aria-label="${escapeHtml(t('analysis.pickCreative'))}">${data.map((c) => {
      const url = safeUrl(thumb.get(c.storage_path) || '');
      const preview = url
        ? (c.media_type === 'video'
          ? `<video src="${escapeHtml(url)}#t=0.1" muted playsinline preload="metadata" aria-label=""></video>`
          : `<img src="${escapeHtml(url)}" alt="" loading="lazy">`)
        : '<span class="subtle" aria-hidden="true">▶</span>';
      return `<label class="pick">
        <input type="radio" name="creative" value="${c.id}">
        <div class="creative-media">${preview}</div>
        <div class="pick-body"><strong>${escapeHtml(c.file_name)}</strong>${escapeHtml(t(`creatives.status.${c.status}`))}</div>
      </label>`;
    }).join('')}</div>`;

    const preselect = new URLSearchParams(location.search).get('creative');
    const initial = data.find((c) => c.id === preselect) ?? data[0];
    pickerEl.querySelector(`input[value="${initial.id}"]`).checked = true;
    select(initial.id);
  });

  pickerEl.addEventListener('change', (e) => { if (e.target.name === 'creative') select(e.target.value); });

  async function select(id) {
    selected = creatives.find((c) => c.id === id);
    analyzeBtn.disabled = !selected;
    $('#create-link').href = `/dashboard/campaign-create.html?creative=${encodeURIComponent(id)}`;
    await Promise.all([loadLatest(), loadHistory()]);
  }

  async function loadLatest() {
    await withSection(reportEl, async () => {
      const { data, error } = await supabase.from('ai_analysis').select('*')
        .eq('creative_id', selected.id).eq('status', 'completed').order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      analyzeBtn.textContent = t(data ? 'analysis.reanalyze' : 'analysis.analyze');
      $('#report-footer').hidden = !data;
      reportEl.innerHTML = data ? renderAnalysis(data) : `<p class="muted">${escapeHtml(t('analysis.none'))}</p>`;
    });
  }

  async function loadHistory() {
    const el = $('#history');
    await withSection(el, async () => {
      const { data, error } = await supabase.from('ai_analysis')
        .select('id, status, suitability_score, model, is_simulated, error_message, created_at')
        .eq('creative_id', selected.id).order('created_at', { ascending: false }).limit(10);
      if (error) throw error;
      if (!data.length) { el.innerHTML = `<p class="empty">${escapeHtml(t('analysis.none'))}</p>`; return; }
      el.innerHTML = `<table class="table"><tbody>${data.map((a) => `<tr>
        <td>${escapeHtml(formatDate(a.created_at))}</td>
        <td>${a.status === 'completed' ? `<span class="ltr">${a.suitability_score ?? '—'}/100</span>` : `<span class="badge badge-danger">${escapeHtml(t('analysis.statusFailed'))}</span>`}</td>
        <td class="mono">${escapeHtml(a.model)}</td>
        <td>${a.is_simulated ? `<span class="badge badge-sim">${escapeHtml(t('common.simulated'))}</span>` : ''}</td>
      </tr>`).join('')}</tbody></table>`;
    });
  }

  analyzeBtn.addEventListener('click', async () => {
    if (!selected) return;
    setLoading(analyzeBtn, true);
    const progress = (key, ratio) => {
      const pct = ratio !== undefined ? ` ${Math.round(ratio * 100)}%` : '';
      reportEl.innerHTML = `<div class="loading-block"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(t(key))}${pct}</span></div>`;
    };
    try {
      const analysis = await runAnalysis({ creative: selected, businessId, onStage: progress });
      reportEl.innerHTML = renderAnalysis(analysis);
      $('#report-footer').hidden = false;
      analyzeBtn.textContent = t('analysis.reanalyze');
      toast(t('analysis.done'), 'success');
      loadHistory();
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
      await loadLatest();
    } finally {
      setLoading(analyzeBtn, false);
    }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'ai-analysis', title: t('analysis.title') });
if (ctx) init(ctx);
