/**
 * api.js — calls Supabase Edge Functions (the only place secrets and Meta /
 * OpenAI requests live). Sends the user's JWT; the function re-verifies it.
 */
import { CONFIG } from './config.js';
import { supabase } from './supabase.js';
import { t } from './i18n.js';
import { getActiveBusinessId } from './business.js';

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function callFunction(name, body = {}) {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Invalid function name');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError(401, 'unauthorized', t('errors.unauthorized'));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        apikey: CONFIG.SUPABASE_ANON_KEY,
      },
      // Every call acts on the workspace the user selected (team members can belong to several).
      body: JSON.stringify({ business_id: getActiveBusinessId() ?? undefined, ...body }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw new ApiError(408, 'timeout', t('errors.timeout'));
    throw new ApiError(0, 'network', t('errors.network'));
  } finally {
    clearTimeout(timer);
  }

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const err = payload?.error ?? {};
    if (res.status === 404) {
      throw new ApiError(404, 'not_deployed', t('errors.notDeployed', { name }), null);
    }
    const fallback = t('errors.requestFailed', { status: res.status });
    throw new ApiError(res.status, err.code ?? 'error', err.message ?? fallback, err.details);
  }
  return payload;
}
