/**
 * video-frames.js — extracts JPEG stills from a stored video in the browser and
 * uploads them next to the creative, so the AI can "watch" it without a server-side
 * video toolchain. Frames: opening (hook) + evenly spaced points + the ending.
 */
import { CONFIG } from './config.js';
import { supabase } from './supabase.js';

const MAX_SIDE = 768;

function seek(video, time) {
  return new Promise((resolve, reject) => {
    const onSeeked = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('seek failed')); };
    const cleanup = () => { video.removeEventListener('seeked', onSeeked); video.removeEventListener('error', onError); };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.currentTime = time;
  });
}

function loadVideo(url) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous'; // required so the canvas is not "tainted"
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const timer = setTimeout(() => reject(new Error('video load timeout')), 30000);
    video.onloadeddata = () => { clearTimeout(timer); resolve(video); };
    video.onerror = () => { clearTimeout(timer); reject(new Error('video decode failed')); };
    video.src = url;
  });
}

function frameTimes(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return [0];
  const points = [0.1, 1, 2.5, duration * 0.25, duration * 0.5, duration * 0.75, duration * 0.95];
  return [...new Set(points.filter((t) => t < duration).map((t) => Math.round(t * 10) / 10))].slice(0, 7);
}

/** Returns storage paths of the uploaded frames (first one = opening frame). */
export async function extractAndUploadFrames({ creative, businessId, onProgress }) {
  const { data: signed, error } = await supabase.storage.from(CONFIG.STORAGE_BUCKET).createSignedUrl(creative.storage_path, 600);
  if (error) throw error;

  const video = await loadVideo(signed.signedUrl);
  const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth || MAX_SIDE, video.videoHeight || MAX_SIDE));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((video.videoWidth || MAX_SIDE) * scale);
  canvas.height = Math.round((video.videoHeight || MAX_SIDE) * scale);
  const ctx = canvas.getContext('2d');

  const runId = Date.now().toString(36);
  const times = frameTimes(video.duration);
  const paths = [];
  for (let i = 0; i < times.length; i++) {
    await seek(video, times[i]);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res, rej) => {
      try { canvas.toBlob((b) => (b ? res(b) : rej(new Error('encode failed'))), 'image/jpeg', 0.8); } catch (e) { rej(e); }
    });
    const path = `${businessId}/frames/${creative.id}/${runId}-${i}.jpg`;
    const { error: upErr } = await supabase.storage.from(CONFIG.STORAGE_BUCKET).upload(path, blob, { contentType: 'image/jpeg' });
    if (upErr) throw upErr;
    paths.push(path);
    onProgress?.((i + 1) / times.length);
  }
  video.removeAttribute('src');
  video.load();
  return paths;
}

/** Removes all extracted frames of a creative (used when deleting it). */
export async function deleteFrames(businessId, creativeId) {
  const folder = `${businessId}/frames/${creativeId}`;
  const { data } = await supabase.storage.from(CONFIG.STORAGE_BUCKET).list(folder, { limit: 100 });
  if (data?.length) await supabase.storage.from(CONFIG.STORAGE_BUCKET).remove(data.map((f) => `${folder}/${f.name}`));
}
