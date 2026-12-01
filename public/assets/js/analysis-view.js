/**
 * analysis-view.js — renders an AI creative analysis report (shared by the
 * AI analysis page and the campaign wizard) and runs a new analysis.
 */
import { callFunction } from './api.js';
import { extractAndUploadFrames } from './video-frames.js';
import { escapeHtml, t } from './ui.js';
import { locale } from './i18n.js';

const joinList = (items) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format((items || []).map(String));

const VERDICT_CLASS = { ready: 'badge-success', needs_improvement: 'badge-warning', not_suitable: 'badge-danger' };

function ringColor(score) {
  if (score >= 75) return 'var(--color-success)';
  if (score >= 50) return 'var(--color-warning)';
  return 'var(--color-danger)';
}

function scoreItem(label, s) {
  if (!s) return '';
  const score = Math.max(0, Math.min(10, Number(s.score) || 0));
  return `<div class="score-item">
    <div class="row-between"><span>${escapeHtml(label)}</span><span class="ltr">${score}/10</span></div>
    <div class="bar" role="meter" aria-valuemin="0" aria-valuemax="10" aria-valuenow="${score}" aria-label="${escapeHtml(label)}"><span style="width:${score * 10}%"></span></div>
    <p dir="auto">${escapeHtml(s.assessment || '')}</p>
  </div>`;
}

function list(items) {
  return `<ul>${(items || []).map((x) => `<li dir="auto">${escapeHtml(x)}</li>`).join('')}</ul>`;
}

/** Full report HTML for an ai_analysis row. */
export function renderAnalysis(analysis, { compact = false } = {}) {
  const r = analysis?.result || {};
  const suit = r.advertising_suitability || {};
  const score = analysis.suitability_score ?? suit.score ?? 0;
  const verdict = suit.verdict || 'needs_improvement';
  const sim = analysis.is_simulated || r.simulated;

  const hero = `<div class="score-hero">
    <div class="score-ring" style="--p:${score};--ring-color:${ringColor(score)}" role="img" aria-label="${escapeHtml(t('analysis.suitability'))}: ${score}/100"><span class="ltr">${score}</span></div>
    <div>
      <div class="subtle">${escapeHtml(t('analysis.suitability'))}</div>
      <div class="row" style="margin-top:var(--space-1)">
        <span class="badge ${VERDICT_CLASS[verdict] || ''}">${escapeHtml(t(`analysis.verdict.${verdict}`))}</span>
        ${sim ? `<span class="badge badge-sim">${escapeHtml(t('common.simulated'))}</span>` : ''}
      </div>
      <p dir="auto" style="margin:var(--space-3) 0 0">${escapeHtml(r.summary || '')}</p>
    </div>
  </div>`;

  if (compact) return hero;

  const cta = r.call_to_action || {};
  return `${hero}
    <div class="score-list">
      ${scoreItem(t('analysis.hook'), r.opening_hook)}
      ${scoreItem(t('analysis.quality'), r.visual_quality)}
      ${scoreItem(t('analysis.appeal'), r.visual_appeal)}
      ${scoreItem(t('analysis.composition'), r.composition)}
    </div>
    <div class="report-section">
      <h3>${escapeHtml(t('analysis.cta'))}</h3>
      <p><span class="badge ${cta.present ? 'badge-success' : 'badge-warning'}">${escapeHtml(t(cta.present ? 'analysis.ctaPresent' : 'analysis.ctaMissing'))}</span> <span dir="auto">${escapeHtml(cta.assessment || '')}</span></p>
    </div>
    <div class="report-section">
      <h3>${escapeHtml(t('analysis.improvements'))}</h3>${list(r.improvements)}
    </div>
    <div class="report-section">
      <h3>${escapeHtml(t('analysis.risks'))}</h3>
      ${(r.policy_risks || []).length ? `<div class="alert alert-warning">${list(r.policy_risks)}</div>` : `<p class="muted">${escapeHtml(t('analysis.noRisks'))}</p>`}
    </div>
    <div class="report-section">
      <dl class="kv">
        <dt>${escapeHtml(t('analysis.subject'))}</dt><dd dir="auto">${escapeHtml(r.main_subject || '—')}</dd>
        <dt>${escapeHtml(t('analysis.products'))}</dt><dd dir="auto">${escapeHtml(joinList(r.products_or_services) || '—')}</dd>
        <dt>${escapeHtml(t('analysis.message'))}</dt><dd dir="auto">${escapeHtml(r.promotional_message || '—')}</dd>
        ${r.on_screen_text ? `<dt>${escapeHtml(t('analysis.onScreenText'))}</dt><dd dir="auto">${escapeHtml(r.on_screen_text)}</dd>` : ''}
        <dt>${escapeHtml(t('analysis.reasons'))}</dt><dd dir="auto">${escapeHtml((suit.reasons || []).join(' · ') || '—')}</dd>
      </dl>
      <p class="subtle" style="margin-top:var(--space-4)">${escapeHtml(t('analysis.confidence', { pct: Math.round((Number(r.confidence) || 0) * 100) }))}
        ${analysis.frame_paths?.length ? ` · ${escapeHtml(t('analysis.videoNote'))}` : ''}</p>
    </div>`;
}

/**
 * Runs a new analysis. For videos the browser extracts frames first.
 * onStage(textKey, ratio?) reports progress for the UI.
 */
export async function runAnalysis({ creative, businessId, onStage }) {
  let frame_paths;
  if (creative.media_type === 'video') {
    onStage?.('analysis.extracting', 0);
    try {
      frame_paths = await extractAndUploadFrames({ creative, businessId, onProgress: (r) => onStage?.('analysis.extracting', r) });
    } catch (err) {
      console.error(err);
      const e = new Error(t('analysis.frameError'));
      e.i18nKey = 'analysis.frameError';
      throw e;
    }
  }
  onStage?.('analysis.thinking');
  const { analysis } = await callFunction('ai-analysis', { action: 'analyze', creative_id: creative.id, frame_paths });
  return analysis;
}
