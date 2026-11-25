import { authenticatedFetch } from './api.js';

const jwt = (h) => `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + h * 3600 }))}.s`;
const res = (status, headers = {}, body = {}) => ({
  ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body,
});

let location;
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('access_token', jwt(1));
  localStorage.setItem('refresh_token', 'r1');
  localStorage.setItem('user', '{"username":"sam"}');
  global.fetch = jest.fn();
  delete navigator.locks;
  location = { pathname: '/search-by-title', href: '' };
  Object.defineProperty(window, 'location', { value: location, writable: true, configurable: true });
});

const refreshOk = () => res(200, {}, { access_token: jwt(2), refresh_token: 'r2' });

test('an expired token is refreshed and the request retried without signing out', async () => {
  fetch
    .mockResolvedValueOnce(res(401)) // first try
    .mockResolvedValueOnce(refreshOk()) // /auth/refresh
    .mockResolvedValueOnce(res(200)); // retry
  const response = await authenticatedFetch('/api/v1/x');
  expect(response.status).toBe(200);
  expect(location.href).toBe('');
  expect(localStorage.getItem('refresh_token')).toBe('r2');
  // The retry carries the new token, not the stale one.
  const retryAuth = fetch.mock.calls[2][1].headers.Authorization;
  expect(retryAuth).toBe(`Bearer ${localStorage.getItem('access_token')}`);
});

test('a rejected refresh signs the user out and sends them to login', async () => {
  fetch.mockResolvedValueOnce(res(401)).mockResolvedValueOnce(res(401));
  await authenticatedFetch('/api/v1/x');
  expect(location.href).toBe('/login?expired=1');
  expect(localStorage.getItem('access_token')).toBeNull();
});

test('a refresh that cannot reach the server does not sign the user out', async () => {
  fetch.mockResolvedValueOnce(res(401)).mockRejectedValueOnce(new Error('offline'));
  const response = await authenticatedFetch('/api/v1/x');
  expect(response.status).toBe(401);
  expect(location.href).toBe('');
  expect(localStorage.getItem('refresh_token')).toBe('r1');
});

test('still 401 after a good refresh (account disabled) signs out', async () => {
  fetch.mockResolvedValueOnce(res(401)).mockResolvedValueOnce(refreshOk()).mockResolvedValueOnce(res(401));
  await authenticatedFetch('/api/v1/x');
  expect(location.href).toBe('/login?expired=1');
});

test('a 429 announces how long to wait, without touching the session', async () => {
  const seen = [];
  window.addEventListener('vf:rate-limited', (e) => seen.push(e.detail.retryAfter));
  fetch.mockResolvedValueOnce(res(429, { 'retry-after': '42' }));
  const response = await authenticatedFetch('/api/v1/x');
  expect(response.status).toBe(429);
  expect(seen).toEqual([42]);
  expect(localStorage.getItem('access_token')).not.toBeNull();
});
