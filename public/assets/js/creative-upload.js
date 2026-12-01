/**
 * creative-upload.js — validates and uploads creatives to the private
 * "creatives" storage bucket with real progress, then records metadata.
 */
import { CONFIG } from './config.js';
import { supabase } from './supabase.js';
import { t } from './i18n.js';

const EXT = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Error whose message is a translation key (+ variables). */
export class UploadError extends Error {
  constructor(key, vars) {
    super(t(key, vars));
    this.i18nKey = key;
    this.i18nVars = vars;
  }
}

/** Checks type and size. Returns 'video' | 'image'. */
export function validateFile(file) {
  const { UPLOAD } = CONFIG;
  const isVideo = UPLOAD.VIDEO_TYPES.includes(file.type);
  const isImage = UPLOAD.IMAGE_TYPES.includes(file.type);
  if (!isVideo && !isImage) {
    throw new UploadError('creatives.errType', { name: file.name });
  }
  const maxMb = isVideo ? UPLOAD.VIDEO_MAX_MB : UPLOAD.IMAGE_MAX_MB;
  if (file.size > maxMb * 1024 * 1024) {
    throw new UploadError('creatives.errSize', { name: file.name, mb: maxMb });
  }
  if (file.size === 0) throw new UploadError('creatives.errEmpty', { name: file.name });
  return isVideo ? 'video' : 'image';
}

/** Reads width/height (and duration for video) in the browser. */
export function readMediaMetadata(file, mediaType) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const done = (result, err) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      err ? reject(err) : resolve(result);
    };
    const timer = setTimeout(() => done({ width: null, height: null, duration: null }), 15000);

    if (mediaType === 'image') {
      const img = new Image();
      img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight, duration: null });
      img.onerror = () => done(null, new UploadError('creatives.errImage', { name: file.name }));
      img.src = url;
    } else {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.onloadedmetadata = () => done({
        width: video.videoWidth || null,
        height: video.videoHeight || null,
        duration: Number.isFinite(video.duration) ? Math.round(video.duration * 100) / 100 : null,
      });
      // Some codecs (e.g. certain HEVC .mov files) can't be decoded by every browser;
      // accept the file without metadata rather than blocking the upload.
      video.onerror = () => done({ width: null, height: null, duration: null });
      video.src = url;
    }
  });
}

/** Ad-suitability warnings that do not block the upload. */
export function qualityWarnings(meta, mediaType) {
  const warnings = [];
  if (meta.width && meta.height) {
    if (Math.min(meta.width, meta.height) < 600) warnings.push(t('creatives.wLowRes'));
    const ratio = meta.width / meta.height;
    if (ratio > 2 || ratio < 0.5) warnings.push(t('creatives.wRatio'));
  }
  if (mediaType === 'video' && meta.duration) {
    if (meta.duration > CONFIG.UPLOAD.VIDEO_MAX_SECONDS) warnings.push(t('creatives.wLong'));
    if (meta.duration < 1) warnings.push(t('creatives.wShort'));
  }
  return warnings;
}

/** PUTs the file to Supabase Storage via XHR so we get upload progress events. */
function putObject(path, file, token, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    xhr.open('POST', `${CONFIG.SUPABASE_URL}/storage/v1/object/${CONFIG.STORAGE_BUCKET}/${encodedPath}`);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('apikey', CONFIG.SUPABASE_ANON_KEY);
    xhr.setRequestHeader('Content-Type', file.type);
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.setRequestHeader('cache-control', '3600');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let serverMessage = '';
      try {
        const body = JSON.parse(xhr.responseText);
        serverMessage = body.message || body.error || '';
      } catch { /* keep default */ }
      if (xhr.status === 413 || /exceeded the maximum allowed size/i.test(serverMessage)) {
        return reject(new UploadError('creatives.errProjectLimit'));
      }
      const err = new UploadError('creatives.errUpload', { status: xhr.status });
      if (serverMessage) console.warn('storage upload error:', serverMessage);
      reject(err);
    };
    xhr.onerror = () => reject(new UploadError('creatives.errNetwork'));
    xhr.onabort = () => reject(new UploadError('creatives.errCancelled'));
    xhr.send(file);
  });
}

/**
 * Full upload pipeline. Returns the inserted uploaded_creatives row.
 * If recording metadata fails, the stored file is removed to avoid orphans.
 */
export async function uploadCreative({ file, businessId, userId, onProgress, onStage }) {
  const mediaType = validateFile(file);
  onStage?.(t('creatives.reading'));
  const meta = await readMediaMetadata(file, mediaType);

  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new UploadError('creatives.errSession');

  const path = `${businessId}/${crypto.randomUUID()}.${EXT[file.type]}`;
  onStage?.(t('creatives.uploading'));
  await putObject(path, file, token, onProgress);

  onStage?.(t('creatives.saving'));
  const { data: row, error } = await supabase.from('uploaded_creatives').insert({
    business_id: businessId,
    uploaded_by: userId,
    storage_path: path,
    file_name: file.name.slice(0, 200),
    mime_type: file.type,
    media_type: mediaType,
    file_size_bytes: file.size,
    width: meta.width,
    height: meta.height,
    duration_seconds: meta.duration,
  }).select().single();

  if (error) {
    await supabase.storage.from(CONFIG.STORAGE_BUCKET).remove([path]);
    throw error;
  }
  return { row, warnings: qualityWarnings(meta, mediaType) };
}
