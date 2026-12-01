/**
 * i18n.js — English / Arabic translation engine with RTL support.
 *
 * HTML usage:
 *   <h1 data-i18n="dashboard.title">Dashboard</h1>            → textContent
 *   <input data-i18n-attr="placeholder:settings.categoryPh">   → attributes ("a:key;b:key")
 *   <div data-lang-block="ar" hidden>…</div>                    → whole block per language (legal pages)
 * JS usage:
 *   t('accounts.synced', { a: 2, p: 1, i: 0 })
 *
 * Importing this module translates the page automatically (module scripts run
 * after the HTML is parsed). Adding a language = add a dictionary + entry in DICTS.
 */
import en from './i18n/en.js';
import ar from './i18n/ar.js';

const DICTS = { en, ar };
export const SUPPORTED = Object.keys(DICTS);
const STORAGE_KEY = 'lang';

function detect() {
  let stored = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch { /* storage blocked */ }
  if (SUPPORTED.includes(stored)) return stored;
  const nav = (navigator.language || 'en').slice(0, 2).toLowerCase();
  return SUPPORTED.includes(nav) ? nav : 'en';
}

let current = detect();

export function getLang() { return current; }
export function isRtl() { return DICTS[current].meta.dir === 'rtl'; }

/** BCP-47 locale for Intl formatting. Arabic uses Latin digits for clearer money values. */
export function locale() { return current === 'ar' ? 'ar-IQ-u-nu-latn' : 'en'; }

function lookup(dict, key) {
  return key.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), dict);
}

export function t(key, vars) {
  let s = lookup(DICTS[current], key);
  if (typeof s !== 'string') s = lookup(DICTS.en, key);
  if (typeof s !== 'string') return key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m));
  return s;
}

/** True when a translation exists for key (used to map server error codes). */
export function has(key) {
  return typeof lookup(DICTS[current], key) === 'string' || typeof lookup(DICTS.en, key) === 'string';
}

function applyDocumentAttributes() {
  const html = document.documentElement;
  html.setAttribute('lang', current);
  html.setAttribute('dir', DICTS[current].meta.dir);
}

export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll('[data-i18n-attr]').forEach((el) => {
    el.dataset.i18nAttr.split(';').forEach((pair) => {
      const [attr, key] = pair.split(':').map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, t(key));
    });
  });
  root.querySelectorAll('[data-lang-block]').forEach((el) => { el.hidden = el.dataset.langBlock !== current; });
  root.querySelectorAll('[data-lang-toggle]').forEach((el) => {
    el.textContent = DICTS[current].meta.switchTo;
    el.setAttribute('aria-label', t('common.switchLanguage'));
    el.setAttribute('lang', current === 'ar' ? 'en' : 'ar');
  });
}

/** Persist the language and reload so every dynamic string is rebuilt consistently. */
export function setLang(lang, { reload = true } = {}) {
  if (!SUPPORTED.includes(lang)) return;
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* ignore */ }
  current = lang;
  if (reload) location.reload();
  else { applyDocumentAttributes(); applyTranslations(); }
}

let onChangeHook = null;
/** Lets authenticated pages also save the choice to the user's profile. */
export function onLanguageChange(fn) { onChangeHook = fn; }

export function bindLangToggles(root = document) {
  root.querySelectorAll('[data-lang-toggle]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      const next = current === 'ar' ? 'en' : 'ar';
      try { await onChangeHook?.(next); } catch (e) { console.warn('language save failed', e); }
      setLang(next);
    });
  });
}

// Auto-apply on import.
applyDocumentAttributes();
applyTranslations();
bindLangToggles();
document.documentElement.classList.remove('i18n-pending');
