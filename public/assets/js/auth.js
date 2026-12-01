/**
 * auth.js — authentication and route guarding on top of Supabase Auth.
 */
import { supabase } from './supabase.js';
import { getLang } from './i18n.js';
import { getActiveBusinessId, setActiveBusinessId } from './business.js';

/** Error carrying a translation key (rendered by ui.errorMessage). */
function i18nError(key) {
  const e = new Error(key);
  e.i18nKey = key;
  return e;
}

const LOGIN_PAGE = '/login.html';
const HOME_PAGE = '/dashboard/dashboard.html';

/** Only allow same-origin relative paths as post-login redirects (prevents open redirects). */
export function safeNext(next) {
  if (typeof next !== 'string') return HOME_PAGE;
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return HOME_PAGE;
  return next;
}

export async function signUp({ email, password, fullName, businessName }) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: fullName, business_name: businessName, locale: getLang() },
      emailRedirectTo: `${location.origin}${HOME_PAGE}`,
    },
  });
  if (error) {
    if (/already registered/i.test(error.message)) throw i18nError('auth.alreadyRegistered');
    if (/rate limit/i.test(error.message)) throw i18nError('auth.rateLimited');
    throw error;
  }
  // When email confirmation is ON, session is null until the user confirms.
  return { needsConfirmation: !data.session };
}

export async function signIn({ email, password }) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    if (/email not confirmed/i.test(error.message)) throw i18nError('auth.emailNotConfirmed');
    if (/invalid login credentials/i.test(error.message)) throw i18nError('auth.invalidCredentials');
    if (/rate limit/i.test(error.message)) throw i18nError('auth.rateLimited');
    throw error;
  }
}

export async function signOut() {
  await supabase.auth.signOut();
  location.replace(LOGIN_PAGE);
}

export async function requestPasswordReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${location.origin}/reset-password.html`,
  });
  if (error) {
    if (/rate limit/i.test(error.message)) throw i18nError('auth.rateLimited');
    throw error;
  }
}

export async function updatePassword(password) {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

export async function getSession() {
  const { data } = await supabase.auth.getSession();
  return data.session;
}

/** On login/register pages: skip the form if already signed in. */
export async function redirectIfAuthenticated() {
  const session = await getSession();
  if (session) {
    const next = new URLSearchParams(location.search).get('next');
    if (location.pathname.includes('/public/')) {
      location.replace('./dashboard/dashboard.html');
    } else {
      location.replace(safeNext(next));
    }
    return true;
  }
  return false;
}

/**
 * Guards an authenticated page. Redirects to login when signed out, and to the
 * dashboard when an admin page is opened by a non-admin. Returns the context
 * used across the app: { user, profile, business, subscription, isAdmin }.
 */
export async function requireAuth({ admin = false } = {}) {
  const session = await getSession();
  if (!session) {
    location.replace(`${LOGIN_PAGE}?next=${encodeURIComponent(location.pathname + location.search)}`);
    return new Promise(() => {}); // halt page script while navigating
  }
  const user = session.user;

  const [profileRes, rolesRes, membersRes] = await Promise.all([
    supabase.from('profiles').select('id, email, full_name, timezone, locale, is_suspended').eq('id', user.id).maybeSingle(),
    supabase.from('user_roles').select('role').eq('user_id', user.id),
    supabase.from('business_members').select('role, business_id, created_at, businesses(*)').eq('user_id', user.id).order('created_at'),
  ]);
  if (profileRes.error) throw profileRes.error;
  if (rolesRes.error) throw rolesRes.error;
  if (membersRes.error) throw membersRes.error;

  // Active workspace: remembered choice → own business → first membership.
  const memberships = (membersRes.data ?? []).filter((m) => m.businesses);
  const remembered = getActiveBusinessId();
  const current = memberships.find((m) => m.business_id === remembered)
    ?? memberships.find((m) => m.role === 'owner') ?? memberships[0] ?? null;
  if (current) setActiveBusinessId(current.business_id);
  const businessRes = { data: current?.businesses ?? null };

  if (profileRes.data?.is_suspended) {
    await supabase.auth.signOut();
    location.replace(`${LOGIN_PAGE}?suspended=1`);
    return new Promise(() => {});
  }

  const isAdmin = (rolesRes.data ?? []).some((r) => r.role === 'admin' || r.role === 'super_admin');
  if (admin && !isAdmin) {
    location.replace(HOME_PAGE);
    return new Promise(() => {});
  }

  let subscription = null;
  if (businessRes.data) {
    const { data } = await supabase
      .from('subscriptions')
      .select('plan, status, trial_ends_at, current_period_end')
      .eq('business_id', businessRes.data.id)
      .maybeSingle();
    subscription = data;
  }

  // Bounce to login if the session ends in another tab.
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') location.replace(LOGIN_PAGE);
  });

  return {
    user, profile: profileRes.data, business: businessRes.data, subscription, isAdmin,
    role: current?.role ?? null,
    memberships: memberships.map((m) => ({ id: m.business_id, name: m.businesses.name, role: m.role })),
  };
}

export const PASSWORD_RULES = {
  minLength: 10,
  /** Returns a translation key, or '' when the password is acceptable. */
  check(pw) {
    if (pw.length < 10) return 'auth.passwordHint';
    if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw)) return 'auth.passwordWeak';
    return '';
  },
};
