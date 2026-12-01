// notifications.js — full notification list with unread filter, paging and mark-as-read.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { $, errorMessage, escapeHtml, formatDate, t, timeAgo, toast } from '../ui.js';

const PAGE = 25;
const state = { userId: null, offset: 0, filter: 'all' };
const ICON_BADGE = { info: 'badge-info', success: 'badge-success', warning: 'badge-warning', error: 'badge-danger' };

function internalLink(link) {
  return typeof link === 'string' && link.startsWith('/') && !link.startsWith('//') ? link : null;
}

async function load(reset = true) {
  if (reset) { state.offset = 0; $('#list').innerHTML = `<p class="muted">${escapeHtml(t('common.loading'))}</p>`; }
  let q = supabase.from('notifications').select('id, type, title, body, link, read_at, created_at')
    .eq('user_id', state.userId).order('created_at', { ascending: false }).range(state.offset, state.offset + PAGE - 1);
  if (state.filter === 'unread') q = q.is('read_at', null);
  const { data, error } = await q;
  if (error) { $('#list').innerHTML = `<div class="alert alert-danger"><p>${escapeHtml(errorMessage(error))}</p></div>`; return; }
  const html = data.map((n) => `
    <li class="${n.read_at ? '' : 'is-unread'}" data-id="${n.id}">
      <div class="row-between">
        <span><span class="badge ${ICON_BADGE[n.type] ?? ''}">${escapeHtml(t(`notifications.types.${n.type}`))}</span>
          <strong dir="auto">${escapeHtml(n.title)}</strong></span>
        <time class="subtle" datetime="${escapeHtml(n.created_at)}" title="${escapeHtml(formatDate(n.created_at))}">${escapeHtml(timeAgo(n.created_at))}</time>
      </div>
      ${n.body ? `<div class="muted" dir="auto">${escapeHtml(n.body)}</div>` : ''}
      <div class="row" style="margin-top:6px">
        ${internalLink(n.link) ? `<a href="${escapeHtml(internalLink(n.link))}" data-open>${escapeHtml(t('common.open'))}</a>` : ''}
        ${n.read_at ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-read>${escapeHtml(t('notifications.markRead'))}</button>`}
      </div>
    </li>`).join('');
  if (reset) {
    $('#list').innerHTML = data.length ? `<ul class="notice-list">${html}</ul>` : `<p class="empty">${escapeHtml(t('dashboard.caughtUp'))}</p>`;
  } else {
    $('#list .notice-list')?.insertAdjacentHTML('beforeend', html);
  }
  state.offset += data.length;
  $('#more').hidden = data.length < PAGE;
}

async function markRead(ids) {
  let q = supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', state.userId).is('read_at', null);
  if (ids) q = q.in('id', ids);
  const { error } = await q;
  if (error) toast(errorMessage(error), 'error');
  return !error;
}

function init(ctx) {
  state.userId = ctx.user.id;
  load();
  $('#filter').addEventListener('change', (e) => { state.filter = e.target.value; load(); });
  $('#more').addEventListener('click', () => load(false));
  $('#mark-all').addEventListener('click', async () => { if (await markRead(null)) load(); });
  $('#list').addEventListener('click', async (e) => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    if (e.target.closest('[data-read]')) {
      if (await markRead([li.dataset.id])) { li.classList.remove('is-unread'); e.target.closest('[data-read]').remove(); }
    } else if (e.target.closest('[data-open]') && li.classList.contains('is-unread')) {
      markRead([li.dataset.id]); // fire and forget; navigation continues
    }
  });
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'notifications', title: t('notifications.title') });
if (ctx) init(ctx);
