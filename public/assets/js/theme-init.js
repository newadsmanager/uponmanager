/*
 * theme-init.js — classic (non-module) script loaded in <head>, before first paint.
 *  1. Applies the saved light/dark theme (no flash).
 *  2. Sets <html lang> and dir="rtl" for Arabic so the layout never jumps.
 *  3. Hides the page briefly until i18n.js has translated it (no English flash
 *     for Arabic users). A timeout guarantees the page is shown even if JS fails.
 */
(function () {
  var html = document.documentElement;
  var theme = null;
  var lang = null;
  try {
    theme = localStorage.getItem('theme');
    lang = localStorage.getItem('lang');
  } catch (e) { /* storage blocked */ }

  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  html.setAttribute('data-theme', theme);

  if (lang !== 'en' && lang !== 'ar') {
    lang = (navigator.language || 'en').slice(0, 2).toLowerCase() === 'ar' ? 'ar' : 'en';
  }
  html.setAttribute('lang', lang);
  html.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  if (lang !== 'en') {
    html.classList.add('i18n-pending');
    setTimeout(function () { html.classList.remove('i18n-pending'); }, 2500);
  }

  var pathname = window.location.pathname;
  var inApp = /\/(dashboard|admin)\//.test(pathname);
  if (inApp) {
    document.addEventListener('DOMContentLoaded', function () {
      if (document.body) document.body.classList.add('dashboard-page');
    });
  }
  var base = inApp ? '../assets/images/' : './assets/images/';
  var favicon = document.querySelector('link[rel="icon"]');
  if (favicon) {
    favicon.href = base + 'AAM.png';
    favicon.type = 'image/png';
  }
})();
