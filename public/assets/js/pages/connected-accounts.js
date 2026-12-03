// connected-accounts.js — Meta OAuth connect/sync/disconnect and account selection.
import { bootPage } from '../app.js';
import { supabase } from '../supabase.js';
import { callFunction } from '../api.js';
import {
  $, confirmDialog, errorMessage, escapeHtml, formatDate, safeUrl, setLoading, t, toast, withSection,
} from '../ui.js';


const OAUTH_REASONS = ['invalid_state', 'expired_state', 'permission_denied', 'missing_permissions', 'missing_code', 'exchange_failed'];
const ACCOUNT_STATUS_CLASS = { 1: 'badge-success', 2: 'badge-danger', 3: 'badge-warning', 7: 'badge-warning', 9: 'badge-warning', 101: 'badge-danger' };
const CONNECTION_STATUS_CLASS = { active: 'badge-success', expired: 'badge-warning', revoked: 'badge-danger', error: 'badge-danger' };

function showAlert(type, text) {
  const el = $('#page-alert');
  el.className = `alert alert-${type}`;
  el.innerHTML = `<p>${escapeHtml(text)}</p>`;
  el.hidden = false;
}

function simBadge(row) {
  return row.is_simulated ? ` <span class="badge badge-sim">${escapeHtml(t('common.simulated'))}</span>` : '';
}

async function init(ctx) {
  const businessId = ctx.business.id;

  async function sync(connectionId, button, quiet = false) {
    setLoading(button, true);
    try {
      const r = await callFunction('meta-accounts', { action: 'sync', connection_id: connectionId });
      const msg = t(r.simulated ? 'accounts.syncedSim' : 'accounts.synced', { a: r.ad_accounts, p: r.pages, i: r.instagram_accounts });
      if (quiet) showAlert(r.simulated ? 'sim' : 'success', msg);
      else toast(msg, 'success');
      const profileMedia = Number(r.profile_media ?? 0);
      if (profileMedia > 0) toast(t('profileImported', { n: profileMedia }), 'success');
      await reloadAll(businessId);
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
    } finally {
      setLoading(button, false);
    }
  }

  async function disconnect(connectionId, button) {
    const ok = await confirmDialog({
      title: t('accounts.disconnectTitle'),
      message: t('accounts.disconnectBody'),
      confirmText: t('accounts.disconnect'),
      danger: true,
    });
    if (!ok) return;
    setLoading(button, true);
    try {
      await callFunction('meta-oauth', { action: 'disconnect', connection_id: connectionId });
      toast(t('accounts.disconnected'), 'success');
      await reloadAll(businessId);
    } catch (err) {
      toast(errorMessage(err), 'error', 8000);
      setLoading(button, false);
    }
  }

  // Result of the OAuth redirect
  const params = new URLSearchParams(location.search);
  if (params.get('meta') === 'connected') {
    showAlert('success', t('accounts.connectedSyncing'));
    const id = params.get('connection');
    history.replaceState(null, '', location.pathname);
    if (id) sync(id, null, true);
  } else if (params.get('meta') === 'error') {
    const reason = params.get('reason');
    showAlert('danger', OAUTH_REASONS.includes(reason) ? t(`accounts.oauth.${reason}`) : t('accounts.connectFailed'));
    history.replaceState(null, '', location.pathname);
  }

  $('#connect-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    setLoading(btn, true);
    try {
      const { url, simulated } = await callFunction('meta-oauth', { action: 'start', business_id: businessId });
      if (simulated) {
        const translated = t('accounts.liveModeRequired');
        const message = translated === 'accounts.liveModeRequired'
          ? 'Meta live login is not configured yet. Facebook username and password login will appear only after META_APP_ID and META_APP_SECRET are set and Edge Functions are redeployed.'
          : translated;
        showAlert('warning', message);
        setLoading(btn, false);
        return;
      }
      const target = new URL(url);
      const allowed = target.hostname === 'www.facebook.com' || target.hostname.endsWith('.supabase.co');
      if (target.protocol !== 'https:' || !allowed) throw new Error(t('accounts.badUrl'));
      location.assign(target.href);
    } catch (err) {
      if (err.status === 404 || err.code === 'not_deployed') {
        showAlert('danger', t('errors.notDeployed', { name: 'meta-oauth' }) + ' Deploy Supabase Edge Functions and set ALLOWED_ORIGINS for http://127.0.0.1:5500.');
      } else {
        toast(errorMessage(err), 'error', 8000);
      }
      setLoading(btn, false);
    }
  });

  $('#main').addEventListener('click', async (e) => {
    const syncBtn = e.target.closest('[data-sync]');
    const discBtn = e.target.closest('[data-disconnect]');
    if (syncBtn) await sync(syncBtn.dataset.sync, syncBtn);
    if (discBtn) await disconnect(discBtn.dataset.disconnect, discBtn);
  });
  $('#main').addEventListener('change', async (e) => {
    const input = e.target.closest('[data-select-table]');
    if (input) await toggleSelected(input);
  });

  await reloadAll(businessId);
}

async function reloadAll(businessId) {
  await Promise.all([
    withSection($('#connections'), () => loadConnections(businessId)),
    withSection($('#ad-accounts'), () => loadAdAccounts(businessId)),
    withSection($('#pages'), () => loadPages(businessId)),
    withSection($('#instagram'), () => loadInstagram(businessId)),
  ]);
}

async function loadConnections(businessId) {
  // Explicit column list: token columns are not readable by the browser.
  const { data, error } = await supabase.from('meta_connections')
    .select('id, meta_user_name, meta_user_id, status, is_simulated, scopes, token_expires_at, last_synced_at, last_error')
    .eq('business_id', businessId).order('created_at');
  if (error) throw error;
  if (!data.length) {
    $('#connections').innerHTML = `<div class="empty"><h3>${escapeHtml(t('accounts.noConnection'))}</h3>
      <p>${escapeHtml(t('accounts.noConnectionBody'))}</p></div>`;
    return;
  }
  $('#connections').innerHTML = `<ul class="account-list">${data.map((c) => `
    <li class="account-row">
      <span class="account-icon" aria-hidden="true">f</span>
      <div>
        <div class="name">${escapeHtml(c.meta_user_name || t('accounts.facebookUser'))}${simBadge(c)}
          <span class="badge ${CONNECTION_STATUS_CLASS[c.status] || ''}">${escapeHtml(t(`accounts.status.${c.status}`))}</span></div>
        <div class="meta">${escapeHtml(t('accounts.lastSynced', { date: formatDate(c.last_synced_at) }))}
          ${c.token_expires_at ? ` · ${escapeHtml(t('accounts.accessExpires', { date: formatDate(c.token_expires_at, { dateStyle: 'medium' }) }))}` : ''}</div>
        ${c.last_error ? `<div class="meta" style="color:var(--color-danger)">${escapeHtml(c.last_error)}</div>` : ''}
        ${c.status !== 'active' ? `<div class="meta">${escapeHtml(t('accounts.reconnectHint'))}</div>` : ''}
      </div>
      <div class="row">
        <button type="button" class="btn btn-secondary btn-sm" data-sync="${c.id}" ${c.status !== 'active' ? 'disabled' : ''}>${escapeHtml(t('accounts.sync'))}</button>
        <button type="button" class="btn btn-danger btn-sm" data-disconnect="${c.id}">${escapeHtml(t('accounts.disconnect'))}</button>
      </div>
    </li>`).join('')}</ul>`;
}

function selectSwitch(table, row, label) {
  return `<label class="switch" title="${escapeHtml(label)}">
    <input type="checkbox" data-select-table="${table}" data-id="${row.id}" ${row.is_selected ? 'checked' : ''} aria-label="${escapeHtml(label)}">
    <span class="track"></span></label>`;
}

async function loadAdAccounts(businessId) {
  const [{ data, error }, usage] = await Promise.all([
    supabase.from('ad_accounts')
      .select('id, meta_ad_account_id, name, currency, timezone_name, account_status, is_selected, is_simulated')
      .eq('business_id', businessId).order('name'),
    supabase.rpc('get_business_usage', { p_business_id: businessId }),
  ]);
  if (error) throw error;
  if (usage.data?.limits?.ad_accounts) $('#acct-limit').textContent = t('accounts.planLimit', { n: usage.data.limits.ad_accounts });
  if (!data.length) { $('#ad-accounts').innerHTML = `<p class="muted">${escapeHtml(t('accounts.noAdAccounts'))}</p>`; return; }
  $('#ad-accounts').innerHTML = `<ul class="account-list">${data.map((a) => {
    const known = ACCOUNT_STATUS_CLASS[a.account_status] !== undefined;
    const label = t(`accounts.acctStatus.${known ? a.account_status : 'unknown'}`);
    return `<li class="account-row">
      <span class="account-icon" aria-hidden="true">$</span>
      <div><div class="name">${escapeHtml(a.name)}${simBadge(a)}</div>
        <div class="meta"><span class="mono">${escapeHtml(a.meta_ad_account_id)}</span> · <span class="ltr">${escapeHtml(a.currency || '')}</span> · <span class="badge ${ACCOUNT_STATUS_CLASS[a.account_status] || ''}">${escapeHtml(label)}</span></div></div>
      ${selectSwitch('ad_accounts', a, t('accounts.use', { name: a.name }))}
    </li>`;
  }).join('')}</ul>`;
}

async function loadPages(businessId) {
  const { data, error } = await supabase.from('facebook_pages')
    .select('id, meta_page_id, name, category, picture_url, is_selected, is_simulated')
    .eq('business_id', businessId).order('name');
  if (error) throw error;
  if (!data.length) { $('#pages').innerHTML = `<p class="muted">${escapeHtml(t('accounts.noPages'))}</p>`; return; }
  $('#pages').innerHTML = `<ul class="account-list">${data.map((p) => {
    const pic = safeUrl(p.picture_url || '');
    return `<li class="account-row">
      <span class="account-icon">${pic ? `<img src="${escapeHtml(pic)}" alt="" loading="lazy">` : escapeHtml(p.name[0] || 'P')}</span>
      <div><div class="name">${escapeHtml(p.name)}${simBadge(p)}</div><div class="meta">${escapeHtml(p.category || '')}</div></div>
      ${selectSwitch('facebook_pages', p, t('accounts.use', { name: p.name }))}
    </li>`;
  }).join('')}</ul>`;
}

async function loadInstagram(businessId) {
  const { data, error } = await supabase.from('instagram_accounts')
    .select('id, username, meta_ig_user_id, profile_picture_url, is_simulated, facebook_pages(name)')
    .eq('business_id', businessId).order('username');
  if (error) throw error;
  if (!data.length) { $('#instagram').innerHTML = `<p class="muted">${escapeHtml(t('accounts.noInstagram'))}</p>`; return; }
  $('#instagram').innerHTML = `<ul class="account-list">${data.map((ig) => `
    <li class="account-row">
      <span class="account-icon" aria-hidden="true">IG</span>
      <div><div class="name"><span class="ltr">@${escapeHtml(ig.username || ig.meta_ig_user_id)}</span>${simBadge(ig)}</div>
        <div class="meta">${escapeHtml(t('accounts.linkedTo', { name: ig.facebook_pages?.name || '—' }))}</div></div>
      <span class="badge badge-success">${escapeHtml(t('accounts.available'))}</span>
    </li>`).join('')}</ul>`;
}

async function toggleSelected(input) {
  const table = input.dataset.selectTable;
  if (!['ad_accounts', 'facebook_pages'].includes(table)) return;
  input.disabled = true;
  const { error } = await supabase.from(table).update({ is_selected: input.checked }).eq('id', input.dataset.id);
  input.disabled = false;
  if (error) {
    input.checked = !input.checked;
    toast(errorMessage(error), 'error', 8000); // includes the translated plan-limit message
    return;
  }
  toast(t(input.checked ? 'accounts.selected' : 'accounts.deselected'), 'success', 2500);
}

// Start the page last, so every constant above is initialized.
const ctx = await bootPage({ active: 'connected-accounts', title: t('accounts.title') });
if (ctx) init(ctx);
