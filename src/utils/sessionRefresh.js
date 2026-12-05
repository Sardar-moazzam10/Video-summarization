import { API_BASE_URL } from '../config/baseUrl.js';
import { clearSession, isTokenExpired } from './session.js';

// Outcomes of a refresh. Only "rejected" means the session is really over; "unavailable"
// (offline, server error, rate limited) must never sign someone out.
export const REFRESH_OK = 'ok';
export const REFRESH_REJECTED = 'rejected';
export const REFRESH_UNAVAILABLE = 'unavailable';

const LOCK_NAME = 'vf-session-refresh';
const REQUEST_TIMEOUT_MS = 10000;
const SIGNED_OUT_RECHECK_MS = 30 * 1000;
const REFRESH_EARLY_MS = 5 * 60 * 1000;
// setTimeout overflows above 2^31-1 ms (~24.8 days) and then fires at once, so a 30-day
// token would make the timer loop. Wake up at least this often and re-check instead.
export const MAX_TIMER_MS = 12 * 60 * 60 * 1000;

let inFlight = null;

export function tokenExpiryMs(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(part));
    return exp ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Milliseconds until the access token should be renewed (0 = now), capped for setTimeout. */
export function nextRefreshDelay(accessToken, now = Date.now()) {
  const expiry = tokenExpiryMs(accessToken || '');
  if (!expiry) return 0;
  return Math.min(MAX_TIMER_MS, Math.max(0, expiry - REFRESH_EARLY_MS - now));
}

async function requestRefresh(refreshToken) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: controller?.signal,
    });
    if (response.status === 401 || response.status === 403) return REFRESH_REJECTED;
    if (!response.ok) return REFRESH_UNAVAILABLE;
    const data = await response.json();
    if (!data?.access_token || !data?.refresh_token) return REFRESH_UNAVAILABLE;
    localStorage.setItem('access_token', data.access_token);
    localStorage.setItem('refresh_token', data.refresh_token);
    // Components that read the session once per render (the app frame) need to look again.
    window.dispatchEvent(new Event('vf:session-renewed'));
    return REFRESH_OK;
  } catch {
    return REFRESH_UNAVAILABLE;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function refreshUnderLock(startedWith) {
  const current = localStorage.getItem('refresh_token');
  if (!current) return REFRESH_REJECTED;
  // Each refresh token works once. If another tab rotated while we waited for the lock,
  // replaying ours would look like theft and end the session everywhere.
  if (current !== startedWith) return REFRESH_OK;
  return requestRefresh(current);
}

/** Renew the access token. Concurrent callers (and other tabs) share one request. */
export function refreshSession() {
  if (inFlight) return inFlight;
  const startedWith = localStorage.getItem('refresh_token');
  if (!startedWith) return Promise.resolve(REFRESH_REJECTED);
  const run = () => refreshUnderLock(startedWith);
  const locked = typeof navigator !== 'undefined' && navigator.locks?.request
    ? navigator.locks.request(LOCK_NAME, run)
    : run();
  inFlight = Promise.resolve(locked).finally(() => { inFlight = null; });
  return inFlight;
}

/** Before the first render: an expired access token with a live refresh token is renewed, not dropped. */
export async function ensureSession() {
  if (localStorage.getItem('refresh_token') && isTokenExpired(localStorage.getItem('access_token'))) {
    await refreshSession();
  }
}

const usernameOf = (json) => {
  try { return JSON.parse(json)?.username || null; } catch { return null; }
};

/**
 * Keep the access token fresh for every page, including ones that read it from storage themselves.
 * Also follows other tabs: the account is shared by every tab, but each tab keeps its own
 * working state, which must not outlive a sign-out or pass to another account.
 */
export function startSessionKeepAlive(onExpired, { onSignedOutElsewhere, onUserChanged } = {}) {
  let timer = null;
  let stopped = false;

  const schedule = () => {
    clearTimeout(timer);
    if (stopped) return;
    // Signed out for now (or just about to sign in): look again shortly, it costs one storage read.
    if (!localStorage.getItem('refresh_token')) {
      timer = setTimeout(schedule, SIGNED_OUT_RECHECK_MS);
      return;
    }
    timer = setTimeout(tick, nextRefreshDelay(localStorage.getItem('access_token')));
  };

  async function tick() {
    if (stopped || !localStorage.getItem('refresh_token')) return;
    const due = nextRefreshDelay(localStorage.getItem('access_token')) === 0;
    if (due) {
      const outcome = await refreshSession();
      if (outcome === REFRESH_REJECTED) {
        onExpired?.();
        return;
      }
      if (outcome === REFRESH_UNAVAILABLE) {
        // Retry soon, but not in a tight loop.
        timer = setTimeout(tick, 30 * 1000);
        return;
      }
    }
    schedule();
  }

  const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
  const onStorage = (e) => {
    if (e.key === 'refresh_token' && e.oldValue && !e.newValue) {
      onSignedOutElsewhere?.();
      return;
    }
    if (e.key === 'user' && e.newValue && usernameOf(e.oldValue) && usernameOf(e.oldValue) !== usernameOf(e.newValue)) {
      onUserChanged?.();
      return;
    }
    if (e.key === 'access_token' || e.key === 'refresh_token') schedule();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('storage', onStorage);
  schedule();

  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('storage', onStorage);
  };
}

/** End the session on purpose: revoke the refresh token on the server, then clear the browser. */
export function signOut() {
  const refreshToken = localStorage.getItem('refresh_token');
  if (refreshToken) {
    // Best effort: the browser is cleared either way, and the token expires on its own.
    fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
      keepalive: true,
    }).catch(() => {});
  }
  clearSession();
}

/** Seconds to wait from a 429's Retry-After header (works for fetch Headers, axios headers and plain objects). */
export function retryAfterSeconds(headers) {
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  const seconds = parseInt(raw, 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
}

export function announceRateLimited(headers) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('vf:rate-limited', { detail: { retryAfter: retryAfterSeconds(headers) } }));
}
