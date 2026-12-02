// ai-analysis.js — choose a creative, run AI analysis, read the report and history.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { CONFIG } from '../config.js';
import { renderAnalysis, runAnalysis } from '../analysis-view.js';
import { callFunction } from '../api.js';
import { getLang } from '../i18n.js';
import { $, errorMessage, escapeHtml, formatDate, safeUrl, setLoading, t, toast, withSection } from '../ui.js';


function init(ctx) {
  const businessId = ctx.business.id;
  let creatives = [];
  let selected = null;
  let latestAnalysis = null;

  const pickerEl = $('#creatives');
  const reportEl = $('#report');
  const analyzeBtn = $('#analyze-btn');
  const translateBtn = $('#translate-btn');
  const reportLanguage = $('#report-language');
  reportLanguage.value = getLang();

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
          ? `<span class="subtle video-preview-placeholder" data-preview-url="${escapeHtml(url)}" aria-hidden="true">▶</span>`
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

    for (const placeholder of pickerEl.querySelectorAll('[data-preview-url]')) {
      const url = placeholder.dataset.previewUrl;
      generateVideoPoster(url, placeholder.parentElement);
    }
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
      latestAnalysis = data;
      translateBtn.disabled = !data;
      if (data) reportLanguage.value = getLang();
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
      latestAnalysis = analysis;
      translateBtn.disabled = false;
      reportEl.innerHTML = renderAnalysis(analysis);
      $('#report-footer').hidden = false;
      analyzeBtn.textContent = t('analysis.reanalyze');
      toast(t('analysis.done'), 'success');
      loadHistory();
      reportLanguage.value = getLang();
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
      await loadLatest();
    } finally {
      setLoading(analyzeBtn, false);
    }
  });

  translateBtn.addEventListener('click', async () => {
    if (!latestAnalysis) return;
    setLoading(translateBtn, true);
    try {
      const { analysis } = await callFunction('ai-analysis', {
        action: 'translate',
        business_id: businessId,
        analysis_id: latestAnalysis.id,
        language: reportLanguage.value,
      });
      latestAnalysis = analysis;
      reportEl.innerHTML = renderAnalysis(analysis);
      translateBtn.disabled = false;
      toast(t('analysis.translated'), 'success');
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
    } finally {
      setLoading(translateBtn, false);
    }
  });

  async function generateVideoPoster(url, container) {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    const timer = setTimeout(() => {
      container.innerHTML = `<span class="subtle">${escapeHtml(t('creatives.previewUnavailable'))}</span>`;
    }, 15000);

    const cleanup = () => clearTimeout(timer);

    video.addEventListener('error', () => {
      cleanup();
      container.innerHTML = `<span class="subtle">${escapeHtml(t('creatives.previewUnavailable'))}</span>`;
    }, { once: true });

    video.addEventListener('loadedmetadata', () => {
      video.currentTime = Math.min(0.1, Math.max(0, (Number.isFinite(video.duration) ? video.duration : 1) / 10));
    }, { once: true });

    video.addEventListener('seeked', () => {
      try {
        const maxSide = 640;
        const scale = Math.min(1, maxSide / Math.max(video.videoWidth || maxSide, video.videoHeight || maxSide));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((video.videoWidth || maxSide) * scale));
        canvas.height = Math.max(1, Math.round((video.videoHeight || maxSide) * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        cleanup();
        container.innerHTML = `<img src="${escapeHtml(dataUrl)}" alt="" loading="lazy">`;
      } catch {
        cleanup();
        container.innerHTML = `<span class="subtle">${escapeHtml(t('creatives.previewUnavailable'))}</span>`;
      }
    }, { once: true });

    video.src = `${url}#t=0.1`;
  }
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'ai-analysis', title: t('analysis.title') });
if (ctx) init(ctx);
