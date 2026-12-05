import { ensureSession, nextRefreshDelay, refreshSession, signOut, MAX_TIMER_MS } from './sessionRefresh.js';

const jwt = (expSeconds) => `h.${btoa(JSON.stringify({ exp: expSeconds }))}.s`;
const inHours = (h) => Math.floor(Date.now() / 1000) + h * 3600;
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const fail = (status) => ({ ok: false, status, json: async () => ({}) });

beforeEach(() => {
  localStorage.clear();
  global.fetch = jest.fn();
  delete navigator.locks;
});

function signedIn({ access = jwt(inHours(1)), refresh = 'r1' } = {}) {
  localStorage.setItem('access_token', access);
  localStorage.setItem('refresh_token', refresh);
  localStorage.setItem('user', '{"username":"sam"}');
}

test('stores the rotated tokens and keeps the user', async () => {
  signedIn();
  const fresh = jwt(inHours(2));
  fetch.mockResolvedValue(ok({ access_token: fresh, refresh_token: 'r2' }));

  expect(await refreshSession()).toBe('ok');

  expect(localStorage.getItem('access_token')).toBe(fresh);
  expect(localStorage.getItem('refresh_token')).toBe('r2');
  expect(localStorage.getItem('user')).toBe('{"username":"sam"}');
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ refresh_token: 'r1' });
});

test('concurrent callers share one request (a refresh token works only once)', async () => {
  signedIn();
  fetch.mockResolvedValue(ok({ access_token: jwt(inHours(2)), refresh_token: 'r2' }));
  const results = await Promise.all([refreshSession(), refreshSession(), refreshSession()]);
  expect(results).toEqual(['ok', 'ok', 'ok']);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('another tab that rotated while we waited for the lock is reused, not replayed', async () => {
  signedIn();
  // The lock is held by another tab, which stores a new pair before releasing it.
  navigator.locks = {
    request: async (_name, run) => {
      localStorage.setItem('refresh_token', 'r-from-other-tab');
      localStorage.setItem('access_token', jwt(inHours(2)));
      return run();
    },
  };
  expect(await refreshSession()).toBe('ok');
  expect(fetch).not.toHaveBeenCalled();
});

test('a rejected refresh token is reported as rejected', async () => {
  signedIn();
  fetch.mockResolvedValue(fail(401));
  expect(await refreshSession()).toBe('rejected');
});

test('a network failure or server error is "unavailable" and keeps the session', async () => {
  signedIn();
  fetch.mockRejectedValueOnce(new Error('offline'));
  expect(await refreshSession()).toBe('unavailable');
  fetch.mockResolvedValueOnce(fail(503));
  expect(await refreshSession()).toBe('unavailable');
  fetch.mockResolvedValueOnce(fail(429));
  expect(await refreshSession()).toBe('unavailable');
  expect(localStorage.getItem('refresh_token')).toBe('r1');
});

test('without a refresh token there is nothing to refresh', async () => {
  localStorage.setItem('access_token', jwt(inHours(1)));
  expect(await refreshSession()).toBe('rejected');
  expect(fetch).not.toHaveBeenCalled();
});

test('the timer never exceeds the browser limit, even for a 30-day token', () => {
  // setTimeout overflows above ~24.8 days and would fire immediately, looping.
  const delay = nextRefreshDelay(jwt(inHours(24 * 30)), Date.now());
  expect(delay).toBeGreaterThan(0);
  expect(delay).toBeLessThanOrEqual(MAX_TIMER_MS);
  expect(MAX_TIMER_MS).toBeLessThan(2 ** 31 - 1);
});

test('refresh is scheduled shortly before expiry, and at once when already inside the window', () => {
  const now = Date.now();
  const delay = nextRefreshDelay(jwt(Math.floor(now / 1000) + 3600), now);
  expect(delay).toBeGreaterThan(50 * 60 * 1000);
  expect(delay).toBeLessThan(60 * 60 * 1000);
  expect(nextRefreshDelay(jwt(Math.floor(now / 1000) + 60), now)).toBe(0);
});

test('startup refreshes an expired access token that still has a refresh token', async () => {
  signedIn({ access: jwt(inHours(-1)) });
  const fresh = jwt(inHours(1));
  fetch.mockResolvedValue(ok({ access_token: fresh, refresh_token: 'r2' }));
  await ensureSession();
  expect(localStorage.getItem('access_token')).toBe(fresh);
});

test('startup does not call the server for a still-valid token', async () => {
  signedIn();
  await ensureSession();
  expect(fetch).not.toHaveBeenCalled();
});

test('signing out tells the server to revoke the refresh token, then clears the browser', async () => {
  signedIn();
  fetch.mockResolvedValue(ok({}));
  signOut();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ refresh_token: 'r1' });
  expect(fetch.mock.calls[0][0]).toMatch(/\/api\/v1\/auth\/logout$/);
  expect(localStorage.getItem('access_token')).toBeNull();
  expect(localStorage.getItem('refresh_token')).toBeNull();
});

// This Jest has no async timer helpers, so let pending promise callbacks run by hand.
const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

describe('keep-alive', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const { startSessionKeepAlive } = require('./sessionRefresh.js');

  test('a user who signs in after the page loaded is picked up and renewed before expiry', async () => {
    const stop = startSessionKeepAlive(jest.fn());
    // Signs in later, with a token that is already inside the renewal window.
    signedIn({ access: jwt(Math.floor(Date.now() / 1000) + 120) });
    const fresh = jwt(inHours(1));
    fetch.mockResolvedValue(ok({ access_token: fresh, refresh_token: 'r2' }));

    jest.advanceTimersByTime(31 * 1000);
    await flush();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('access_token')).toBe(fresh);
    stop();
  });

  test('a rejected refresh tells the app the session is over', async () => {
    signedIn({ access: jwt(Math.floor(Date.now() / 1000) + 120) });
    fetch.mockResolvedValue(fail(401));
    const onExpired = jest.fn();
    const stop = startSessionKeepAlive(onExpired);
    jest.advanceTimersByTime(1000);
    await flush();
    expect(onExpired).toHaveBeenCalledTimes(1);
    stop();
  });
});

test('a successful refresh announces the renewed session so the app shell can re-read it', async () => {
  signedIn({ access: jwt(inHours(-1)) });
  fetch.mockResolvedValue(ok({ access_token: jwt(inHours(1)), refresh_token: 'r2' }));
  const seen = jest.fn();
  window.addEventListener('vf:session-renewed', seen);
  await refreshSession();
  window.removeEventListener('vf:session-renewed', seen);
  expect(seen).toHaveBeenCalledTimes(1);
});

// Reproduced in QA (ST11): signing out in tab A left tab B on a signed-in page,
// and the next person to sign in on tab B saw the previous user's search query
// and selected videos, kept in that tab's sessionStorage.
describe('another tab changes the session', () => {
  const { startSessionKeepAlive } = require('./sessionRefresh.js');
  const otherTab = (key, oldValue, newValue) =>
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));

  test('a sign-out in another tab ends the session here too', () => {
    const onSignedOutElsewhere = jest.fn();
    const stop = startSessionKeepAlive(jest.fn(), { onSignedOutElsewhere });
    otherTab('refresh_token', 'r1', null);
    expect(onSignedOutElsewhere).toHaveBeenCalledTimes(1);
    stop();
  });

  test('another account signing in elsewhere is reported, the same account is not', () => {
    const onUserChanged = jest.fn();
    const stop = startSessionKeepAlive(jest.fn(), { onUserChanged });
    otherTab('user', '{"username":"sam"}', '{"username":"sam","firstName":"Sam"}');
    expect(onUserChanged).not.toHaveBeenCalled();
    otherTab('user', '{"username":"sam"}', '{"username":"alex"}');
    expect(onUserChanged).toHaveBeenCalledTimes(1);
    stop();
  });

  test('a token rotation in another tab is not a sign-out', () => {
    const onSignedOutElsewhere = jest.fn();
    const stop = startSessionKeepAlive(jest.fn(), { onSignedOutElsewhere });
    otherTab('refresh_token', 'r1', 'r2');
    expect(onSignedOutElsewhere).not.toHaveBeenCalled();
    stop();
  });
});
