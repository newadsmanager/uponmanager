// creative-library.js — drag-and-drop upload with progress, filtered grid, archive/delete.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { CONFIG } from '../config.js';
import { uploadCreative, validateFile } from '../creative-upload.js';
import { deleteFrames } from '../video-frames.js';
import {
  $, confirmDialog, errorMessage, escapeHtml, formatBytes, formatDate, formatDuration, safeUrl, setLoading, t, toast, withSection,
} from '../ui.js';
import { callFunction } from '../api.js';


const STATUS_CLASS = { uploaded: '', analyzing: 'badge-info', analyzed: 'badge-success', failed: 'badge-danger' };

function init(ctx) {
  const businessId = ctx.business.id;
  const dropzone = $('#dropzone');
  const input = $('#file-input');
  const queue = $('#upload-queue');
  const filter = $('#filter');
  const library = $('#library');
  const urlForm = $('#url-import-form');
  const importUrlBtn = $('#import-url-btn');
  const refresh = () => withSection(library, () => loadLibrary(businessId, filter.value), t('creatives.loadingList'));

  ['dragenter', 'dragover'].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add('is-dragover'); }));
  ['dragleave', 'drop'].forEach((t) => dropzone.addEventListener(t, () => dropzone.classList.remove('is-dragover')));
  dropzone.addEventListener('drop', (e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); });
  input.addEventListener('change', () => { handleFiles(input.files); input.value = ''; });
  filter.addEventListener('change', refresh);
  urlForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!urlForm.reportValidity()) return;
    setLoading(importUrlBtn, true);
    try {
      await callFunction('ai-analysis', {
        action: 'import_url',
        business_id: businessId,
        video_url: urlForm.elements.video_url.value.trim(),
      });
      urlForm.reset();
      toast(t('creatives.urlImported'), 'success');
      refresh();
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
    } finally {
      setLoading(importUrlBtn, false);
    }
  });

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).slice(0, 10);
    if (!files.length) return;
    let uploaded = 0;
    // Sequential uploads keep bandwidth predictable on slower connections.
    for (const file of files) {
      const item = queueItem(file);
      queue.prepend(item.el);
      try {
        validateFile(file);
        const { warnings } = await uploadCreative({
          file, businessId, userId: ctx.user.id,
          onStage: item.stage, onProgress: item.progress,
        });
        item.success(warnings);
        uploaded++;
      } catch (err) {
        item.fail(errorMessage(err));
      }
    }
    if (uploaded) { toast(t('creatives.uploadedCount', { n: uploaded }), 'success'); refresh(); }
  }

  library.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id, path } = btn.dataset;
    btn.disabled = true;
    try {
      if (action === 'archive' || action === 'unarchive') {
        const { error } = await supabase.from('uploaded_creatives').update({ is_archived: action === 'archive' }).eq('id', id);
        if (error) throw error;
        toast(t(action === 'archive' ? 'creatives.archived' : 'creatives.restored'), 'success', 2500);
        refresh();
      } else if (action === 'delete') {
        const ok = await confirmDialog({ title: t('creatives.deleteTitle'), message: t('creatives.deleteBody'), confirmText: t('creatives.delete'), danger: true });
        if (!ok) { btn.disabled = false; return; }
        const { error: rmErr } = await supabase.storage.from(CONFIG.STORAGE_BUCKET).remove([path]);
        if (rmErr) throw rmErr;
        await deleteFrames(businessId, id).catch((e) => console.warn('frame cleanup failed', e));
        const { error } = await supabase.from('uploaded_creatives').delete().eq('id', id);
        if (error) throw error;
        toast(t('creatives.deleted'), 'success', 2500);
        refresh();
      }
    } catch (err) {
      toast(errorMessage(err), 'error');
      btn.disabled = false;
    }
  });

  refresh();
}

function queueItem(file) {
  const el = document.createElement('div');
  el.className = 'upload-item';
  const isImage = file.type.startsWith('image/');
  const thumbUrl = isImage ? URL.createObjectURL(file) : '';
  el.innerHTML = `
    ${isImage ? `<img class="upload-thumb" src="${escapeHtml(thumbUrl)}" alt="">` : '<span class="upload-thumb account-icon" aria-hidden="true">▶</span>'}
    <div style="min-width:0">
      <div class="name">${escapeHtml(file.name)}</div>
      <div class="progress" role="progressbar" aria-label="${escapeHtml(t('creatives.progressLabel', { name: file.name }))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
      <div class="status">${escapeHtml(formatBytes(file.size))} · ${escapeHtml(t('creatives.waiting'))}</div>
    </div>
    <span class="badge">${escapeHtml(t('creatives.queued'))}</span>`;
  const bar = el.querySelector('.progress');
  const status = el.querySelector('.status');
  const badge = el.querySelector('.badge');
  const cleanup = () => { if (thumbUrl) setTimeout(() => URL.revokeObjectURL(thumbUrl), 60000); };
  return {
    el,
    stage: (text) => { status.textContent = `${formatBytes(file.size)} · ${text}`; badge.textContent = t('creatives.working'); badge.className = 'badge badge-info'; },
    progress: (ratio) => {
      const pct = Math.round(ratio * 100);
      bar.firstElementChild.style.width = `${pct}%`;
      bar.setAttribute('aria-valuenow', String(pct));
      status.textContent = `${formatBytes(file.size)} · ${t('creatives.uploadingPct', { pct })}`;
    },
    success: (warnings) => {
      bar.firstElementChild.style.width = '100%';
      badge.textContent = t('creatives.uploadedBadge'); badge.className = 'badge badge-success';
      status.textContent = warnings.length ? `${t('creatives.uploadedBadge')} · ${warnings.join(' ')}` : t('creatives.uploadedBadge');
      if (warnings.length) status.style.color = 'var(--color-warning)';
      cleanup();
    },
    fail: (msg) => {
      badge.textContent = t('creatives.failed'); badge.className = 'badge badge-danger';
      status.textContent = msg; status.style.color = 'var(--color-danger)';
      bar.hidden = true;
      cleanup();
    },
  };
}

async function loadLibrary(businessId, filter) {
  let q = supabase.from('uploaded_creatives')
    .select('id, storage_path, file_name, media_type, mime_type, file_size_bytes, width, height, duration_seconds, status, is_archived, created_at')
    .eq('business_id', businessId).order('created_at', { ascending: false }).limit(60);
  if (filter === 'archived') q = q.eq('is_archived', true);
  else {
    q = q.eq('is_archived', false);
    if (filter === 'video' || filter === 'image') q = q.eq('media_type', filter);
  }
  const { data, error } = await q;
  if (error) throw error;

  const library = $('#library');
  if (!data.length) {
    const arch = filter === 'archived';
    library.innerHTML = `<div class="card"><div class="empty"><h3>${escapeHtml(t(arch ? 'creatives.emptyArchivedTitle' : 'creatives.emptyTitle'))}</h3>
      <p>${escapeHtml(t(arch ? 'creatives.emptyArchivedBody' : 'creatives.emptyBody'))}</p></div></div>`;
    return;
  }

  // Short-lived signed URLs for private previews.
  const { data: signed, error: signErr } = await supabase.storage
    .from(CONFIG.STORAGE_BUCKET).createSignedUrls(data.map((c) => c.storage_path), 3600);
  if (signErr) throw signErr;
  const urlFor = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));

  library.innerHTML = `<div class="creative-grid">${data.map((c) => {
    const url = safeUrl(urlFor.get(c.storage_path) || '');
    const label = t(`creatives.status.${c.status}`);
    const cls = STATUS_CLASS[c.status] ?? '';
    const dims = c.width && c.height ? `${c.width}×${c.height}` : '';
    const media = !url ? `<span class="subtle">${escapeHtml(t('creatives.previewUnavailable'))}</span>`
      : c.media_type === 'video'
        ? `<video src="${escapeHtml(url)}" preload="metadata" muted playsinline controls aria-label="${escapeHtml(c.file_name)}"></video>`
        : `<img src="${escapeHtml(url)}" alt="${escapeHtml(c.file_name)}" loading="lazy">`;
    return `<article class="creative">
      <div class="creative-media">${media}</div>
      <div class="creative-body">
        <div class="creative-name" title="${escapeHtml(c.file_name)}">${escapeHtml(c.file_name)}</div>
        <div class="creative-meta">${escapeHtml([c.media_type === 'video' ? formatDuration(c.duration_seconds) : '', dims, formatBytes(c.file_size_bytes)].filter(Boolean).join(' · '))}</div>
        <div class="row"><span class="badge ${cls}">${escapeHtml(label)}</span><span class="subtle">${escapeHtml(formatDate(c.created_at, { dateStyle: 'medium' }))}</span></div>
        <div class="creative-actions">
          ${c.is_archived ? '' : `<a class="btn btn-secondary btn-sm" href="/dashboard/ai-analysis.html?creative=${c.id}">${escapeHtml(t('nav.aiAnalysis'))}</a>`}
          ${c.is_archived
            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="unarchive" data-id="${c.id}">${escapeHtml(t('creatives.restore'))}</button>`
            : `<button type="button" class="btn btn-secondary btn-sm" data-action="archive" data-id="${c.id}">${escapeHtml(t('creatives.archive'))}</button>`}
          <button type="button" class="btn btn-danger btn-sm" data-action="delete" data-id="${c.id}" data-path="${escapeHtml(c.storage_path)}">${escapeHtml(t('creatives.delete'))}</button>
        </div>
      </div>
    </article>`;
  }).join('')}</div>`;
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'creative-library', title: t('creatives.title') });
if (ctx) init(ctx);
