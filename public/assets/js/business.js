/**
 * business.js — which business (workspace) the user is working in.
 * A user can own one business and be invited to others (team roles).
 */
const KEY = 'activeBusiness';
let active = null;

export const ROLE_RANK = { owner: 4, admin: 3, editor: 2, viewer: 1 };

export function getActiveBusinessId() {
  if (active) return active;
  try { return localStorage.getItem(KEY); } catch { return null; }
}

export function setActiveBusinessId(id) {
  active = id;
  try { localStorage.setItem(KEY, id); } catch { /* ignore */ }
}

export function hasRole(role, min) {
  return (ROLE_RANK[role] ?? 0) >= (ROLE_RANK[min] ?? 0);
}
