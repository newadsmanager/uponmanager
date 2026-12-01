/**
 * ui.js — reusable UI helpers: DOM shortcuts, safe HTML, toasts, loading
 * states, confirm dialogs, formatting, theme toggle, form validation and the
 * authenticated app shell (sidebar + top bar).
 */
import { bindLangToggles, getLang, has, locale, t } from './i18n.js';

export { t };

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** Escape any untrusted value before putting it into innerHTML. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only allow http(s) URLs in src/href attributes built from data. */
export function safeUrl(url) {
  try {
    const u = new URL(url, location.origin);
    return u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'blob:' ? u.href : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
function toastRegion() {
  let region = $('.toast-region');
  if (!region) {
    region = document.createElement('div');
    region.className = 'toast-region';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.appendChild(region);
  }
  return region;
}

export function toast(message, type = 'info', timeoutMs = 5000) {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<p>${escapeHtml(message)}</p><button type="button" aria-label="${escapeHtml(t('common.dismiss'))}">×</button>`;
  const remove = () => el.remove();
  el.querySelector('button').addEventListener('click', remove);
  toastRegion().appendChild(el);
  if (timeoutMs) setTimeout(remove, timeoutMs);
}

/** Human-friendly message for any thrown error (Supabase, ApiError, network...). */
export function errorMessage(err) {
  if (!err) return t('errors.generic');
  if (typeof err === 'string') return err;
  if (err.name === 'AbortError') return t('errors.timeout');
  if (err.message === 'Failed to fetch' || /NetworkError|Load failed/i.test(err.message || '')) return t('errors.network');
  // Server error codes (Edge Functions) → translated text
  if (err.code && has(`errors.${err.code}`)) return t(`errors.${err.code}`);
  // Stable database messages, e.g. "plan_limit_ad_accounts:1"
  const m = /^(plan_limit_[a-z_]+):(\d+)/.exec(err.message || '');
  if (m && has(`errors.${m[1]}`)) return t(`errors.${m[1]}`, { n: m[2] });
  // Already-translated messages from our own modules
  if (err.i18nKey) return t(err.i18nKey, err.i18nVars);
  return err.message || t('errors.generic');
}

// ---------------------------------------------------------------------------
// Loading states
// ---------------------------------------------------------------------------
export function setLoading(button, loading) {
  if (!button) return;
  button.disabled = loading;
  button.classList.toggle('is-loading', loading);
  button.setAttribute('aria-busy', String(loading));
}

export function loadingBlock(text = t('common.loading')) {
  return `<div class="loading-block"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(text)}</span></div>`;
}

export function errorBlock(err, retryLabel = t('common.tryAgain')) {
  return `<div class="empty"><h3>${escapeHtml(t('common.loadFailed'))}</h3><p>${escapeHtml(errorMessage(err))}</p>
    <button type="button" class="btn btn-secondary btn-sm" data-retry>${escapeHtml(retryLabel)}</button></div>`;
}

/** Runs loader() into container with loading + error/retry handling. */
export async function withSection(container, loader, loadingText) {
  container.innerHTML = loadingBlock(loadingText);
  try {
    await loader();
  } catch (err) {
    console.error(err);
    container.innerHTML = errorBlock(err);
    container.querySelector('[data-retry]')?.addEventListener('click', () => withSection(container, loader, loadingText));
  }
}

// ---------------------------------------------------------------------------
// Confirm dialog (native <dialog>)
// ---------------------------------------------------------------------------
export function confirmDialog({ title, message, confirmText = t('common.confirm'), danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    dlg.innerHTML = `
      <form method="dialog">
        <div class="dialog-body"><h2>${escapeHtml(title)}</h2><p class="muted">${escapeHtml(message)}</p></div>
        <div class="dialog-actions">
          <button value="cancel" class="btn btn-secondary">${escapeHtml(t('common.cancel'))}</button>
          <button value="ok" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${escapeHtml(confirmText)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      resolve(dlg.returnValue === 'ok');
      dlg.remove();
    });
    dlg.showModal();
  });
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------
export function formatMoney(cents, currency = 'USD') {
  if (cents === null || cents === undefined) return '—';
  try {
    // Arabic UI shows amounts as "$50.00" (Latin digits, LTR) — clearer than mixed-direction "US$".
    const loc = getLang() === 'ar' ? 'en-US' : locale();
    return new Intl.NumberFormat(loc, { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

export function formatNumber(n) {
  return new Intl.NumberFormat(locale()).format(n ?? 0);
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function formatDate(value, opts = { dateStyle: 'medium', timeStyle: 'short' }) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(locale(), opts).format(new Date(value));
}

export function timeAgo(value) {
  const diff = (Date.now() - new Date(value).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  if (diff < 60) return rtf.format(-Math.round(diff), 'second');
  if (diff < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (diff < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  return rtf.format(-Math.round(diff / 86400), 'day');
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
export function toggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('theme', next); } catch { /* ignore */ }
  return next;
}

export function bindThemeToggles(root = document) {
  $$('[data-theme-toggle]', root).forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = toggleTheme();
      btn.setAttribute('aria-pressed', String(next === 'dark'));
    });
  });
}

// ---------------------------------------------------------------------------
// Form validation
// ---------------------------------------------------------------------------
export function setFieldError(input, message) {
  const errorEl = document.getElementById(`${input.id}-error`);
  if (message) {
    input.setAttribute('aria-invalid', 'true');
    if (errorEl) errorEl.textContent = message;
  } else {
    input.removeAttribute('aria-invalid');
    if (errorEl) errorEl.textContent = '';
  }
}

/**
 * Validates a form with native constraints + optional custom validators.
 * validators: { [inputName]: (value, form) => errorMessage | '' }
 * Returns true when valid; focuses the first invalid field otherwise.
 */
export function validateForm(form, validators = {}) {
  let firstInvalid = null;
  for (const input of form.querySelectorAll('input, select, textarea')) {
    if (!input.name || input.type === 'hidden' || input.disabled) continue;
    let message = '';
    if (!input.checkValidity()) {
      const v = input.validity;
      if (v.valueMissing) message = t('common.required');
      else if (v.typeMismatch) message = input.type === 'email' ? t('common.invalidEmail') : t('common.invalidValue');
      else if (v.tooShort) message = t('common.tooShort', { n: input.minLength });
      else if (v.tooLong) message = t('common.tooLong', { n: input.maxLength });
      else if (v.rangeUnderflow) message = t('common.minValue', { n: input.min });
      else if (v.rangeOverflow) message = t('common.maxValue', { n: input.max });
      else if (v.patternMismatch) message = input.dataset.patternKey ? t(input.dataset.patternKey) : t('common.invalidFormat');
      else if (v.stepMismatch || v.badInput) message = t('common.invalidValue');
      else message = input.validationMessage;
    }
    if (!message && validators[input.name]) message = validators[input.name](input.value, form) || '';
    setFieldError(input, message);
    if (message && !firstInvalid) firstInvalid = input;
  }
  firstInvalid?.focus();
  return !firstInvalid;
}

/** Clears an input's error as soon as the user edits it. */
export function liveClearErrors(form) {
  form.addEventListener('input', (e) => {
    if (e.target.matches('[aria-invalid="true"]')) setFieldError(e.target, '');
  });
}

// ---------------------------------------------------------------------------
// App shell (sidebar + top bar) for authenticated pages
// ---------------------------------------------------------------------------
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"/>',
  rocket: '<path d="M5 15c-1.5 1.5-2 5-2 5s3.5-.5 5-2"/><path d="M9 15 6 12l6-8c3-1 6-1 8 0 1 2 1 5 0 8l-8 6z"/><circle cx="15" cy="9" r="1.5"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/>',
  sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .6 3.5 2.3 3.5 5.2"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
};

export function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

const NAV = [
  { group: 'nav.workspace', items: [
    { id: 'dashboard', label: 'nav.dashboard', href: '/dashboard/dashboard.html', icon: 'home' },
    { id: 'connected-accounts', label: 'nav.connectedAccounts', href: '/dashboard/connected-accounts.html', icon: 'link' },
    { id: 'creative-library', label: 'nav.creativeLibrary', href: '/dashboard/creative-library.html', icon: 'film' },
  ] },
  { group: 'nav.advertising', items: [
    { id: 'campaign-create', label: 'nav.createCampaign', href: '/dashboard/campaign-create.html', icon: 'rocket' },
    { id: 'campaign-manager', label: 'nav.campaigns', href: '/dashboard/campaign-manager.html', icon: 'list' },
    { id: 'ai-analysis', label: 'nav.aiAnalysis', href: '/dashboard/ai-analysis.html', icon: 'spark' },
    { id: 'analytics', label: 'nav.analytics', href: '/dashboard/analytics.html', icon: 'chart' },
  ] },
  { group: 'nav.account', items: [
    { id: 'settings', label: 'nav.settings', href: '/dashboard/settings.html', icon: 'sliders' },
    { id: 'team', label: 'nav.team', href: '/dashboard/team.html', icon: 'users' },
    { id: 'billing', label: 'nav.billing', href: '/dashboard/billing.html', icon: 'card', minRole: 'admin' },
    { id: 'notifications', label: 'nav.notifications', href: '/dashboard/notifications.html', icon: 'bell' },
    { id: 'profile', label: 'nav.profile', href: '/dashboard/profile.html', icon: 'user' },
  ] },
];

const ADMIN_NAV = { group: 'nav.administration', items: [
  { id: 'admin-dashboard', label: 'nav.admin', href: '/admin/dashboard.html', icon: 'shield' },
  { id: 'admin-users', label: 'nav.adminUsers', href: '/admin/users.html', icon: 'users' },
  { id: 'admin-subscriptions', label: 'nav.adminSubscriptions', href: '/admin/subscriptions.html', icon: 'card' },
  { id: 'admin-campaigns', label: 'nav.adminCampaigns', href: '/admin/campaigns.html', icon: 'list' },
  { id: 'admin-ai-usage', label: 'nav.adminAiUsage', href: '/admin/ai-usage.html', icon: 'spark' },
  { id: 'admin-audit-logs', label: 'nav.adminAudit', href: '/admin/audit-logs.html', icon: 'file' },
  { id: 'admin-settings', label: 'nav.adminSettings', href: '/admin/settings.html', icon: 'sliders' },
] };

function initials(name, email) {
  const src = (name || email || '?').trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

/**
 * Renders the sidebar + top bar. Expects the page skeleton:
 *   <div class="app" id="app"><aside class="sidebar" id="sidebar"></aside>
 *     <div class="main"><header class="topbar" id="topbar"></header> ... </div></div>
 * ctx comes from requireAuth(); onSignOut is called by the user menu.
 */
export function renderAppShell({ active, title, ctx, onSignOut, maintenance = false }) {
  const app = $('#app');
  const sidebar = $('#sidebar');
  const topbar = $('#topbar');
  const rank = { owner: 4, admin: 3, editor: 2, viewer: 1 };
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((it) => !it.minRole || (rank[ctx.role] ?? 0) >= rank[it.minRole]) }));
  if (ctx.isAdmin) groups.push(ADMIN_NAV);

  const sub = ctx.subscription ?? {};
  const plan = sub.plan ?? 'trial';
  const expired = sub.status === 'expired' || sub.status === 'canceled';
  const endDate = plan === 'trial' ? sub.trial_ends_at : sub.current_period_end;
  const planMeta = expired ? t('billing.expired')
    : endDate ? t(plan === 'trial' ? 'common.trialEnds' : 'billing.validUntil', { date: formatDate(endDate, { dateStyle: 'medium' }) })
    : '';
  const switcher = (ctx.memberships ?? []).length > 1 ? `
      <label class="workspace-switch"><span class="subtle">${escapeHtml(t('team.workspace'))}</span>
        <select class="select" data-workspace>${ctx.memberships.map((m) => `<option value="${m.id}" ${m.id === ctx.business?.id ? 'selected' : ''}>${escapeHtml(m.name)} · ${escapeHtml(t(`team.roles.${m.role}`))}</option>`).join('')}</select>
      </label>` : '';
  sidebar.setAttribute('aria-label', t('nav.main'));
  sidebar.innerHTML = `
    <a class="brand" href="${previewHref('/dashboard/dashboard.html')}"><span class="brand-mark" aria-hidden="true">A</span>${escapeHtml(t('common.appName'))}</a>
    <nav>
      ${groups.map((g) => `
        <div class="nav-group">
          <div class="nav-group-title">${escapeHtml(t(g.group))}</div>
          ${g.items.map((it) => {
            const label = escapeHtml(t(it.label));
            if (it.href) return `<a class="nav-link" href="${previewHref(it.href)}" ${it.id === active ? 'aria-current="page"' : ''}>${icon(it.icon)}<span>${label}</span></a>`;
            const phase = t('nav.phase', { n: it.soon });
            return `<span class="nav-link" aria-disabled="true" title="${escapeHtml(t('common.soon', { phase }))}">${icon(it.icon)}<span>${label}</span><span class="soon">${escapeHtml(phase)}</span></span>`;
          }).join('')}
        </div>`).join('')}
    </nav>
    <div class="sidebar-footer">
      ${switcher}
      <a class="plan-chip ${expired ? 'is-expired' : ''}" href="${previewHref('/dashboard/billing.html')}"><strong>${escapeHtml(t('common.planLabel', { plan: t(`plans.${plan}`) }))}</strong>
        ${escapeHtml(planMeta || ctx.business?.name || '')}
      </a>
    </div>`;
  sidebar.querySelector('[data-workspace]')?.addEventListener('change', (e) => {
    try { localStorage.setItem('activeBusiness', e.target.value); } catch { /* ignore */ }
    location.assign(previewHref('/dashboard/dashboard.html'));
  });

  const name = ctx.profile?.full_name || '';
  const email = ctx.user.email;
  topbar.innerHTML = `
    <div class="row">
      <button type="button" class="btn btn-ghost btn-icon menu-toggle" aria-label="${escapeHtml(t('nav.openNav'))}" aria-expanded="false" data-menu-toggle>${icon('menu')}</button>
      <h1>${escapeHtml(title)}</h1>
    </div>
    <div class="topbar-actions">
      <button type="button" class="btn btn-ghost btn-sm lang-toggle" data-lang-toggle></button>
      <button type="button" class="btn btn-ghost btn-icon" data-theme-toggle aria-label="${escapeHtml(t('common.toggleTheme'))}">${icon('moon')}</button>
      <div class="user-menu">
        <button type="button" class="user-menu-button" aria-haspopup="true" aria-expanded="false" data-user-menu>
          <span class="avatar" aria-hidden="true">${escapeHtml(initials(name, email))}</span>
          <span class="user-name">${escapeHtml(name || email)}</span>
        </button>
        <div class="user-menu-list" hidden>
          <div class="email ltr">${escapeHtml(email)}</div>
          <a href="${previewHref('/dashboard/profile.html')}">${escapeHtml(t('nav.profile'))}</a>
          <a href="${previewHref('/dashboard/settings.html')}">${escapeHtml(t('nav.settings'))}</a>
          <button type="button" data-sign-out>${escapeHtml(t('common.signOut'))}</button>
        </div>
      </div>
    </div>`;

  if (maintenance) {
    const banner = document.createElement('div');
    banner.className = 'maintenance-banner';
    banner.setAttribute('role', 'status');
    banner.textContent = t('common.maintenance');
    topbar.after(banner);
  }

  // Mobile drawer
  let backdrop = $('.sidebar-backdrop');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.className = 'sidebar-backdrop';
    app.appendChild(backdrop);
  }
  const menuBtn = $('[data-menu-toggle]', topbar);
  const setNav = (open) => {
    app.classList.toggle('nav-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
  };
  menuBtn.addEventListener('click', () => setNav(!app.classList.contains('nav-open')));
  backdrop.addEventListener('click', () => setNav(false));

  // User menu
  const userBtn = $('[data-user-menu]', topbar);
  const list = $('.user-menu-list', topbar);
  const setMenu = (open) => { list.hidden = !open; userBtn.setAttribute('aria-expanded', String(open)); };
  userBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(list.hidden); });
  document.addEventListener('click', (e) => { if (!list.contains(e.target)) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setMenu(false); setNav(false); } });
  $('[data-sign-out]', topbar).addEventListener('click', onSignOut);

  bindThemeToggles(topbar);
  bindLangToggles(topbar);
  // label for the freshly rendered language button
  $('[data-lang-toggle]', topbar).textContent = t('meta.switchTo');
  document.title = `${title} · ${t('common.appName')}`;
}

// Preview-safe navigation helper: deployment keeps absolute /dashboard paths.
export function previewHref(href) {
  if (!location.pathname.includes('/public/dashboard/') || !href.startsWith('/')) return href;
  if (href.startsWith('/dashboard/')) return '.' + href.slice('/dashboard'.length);
  if (href.startsWith('/admin/')) return '../admin' + href.slice('/admin'.length);
  if (href.startsWith('/')) return '..' + href;
  return href;
}
