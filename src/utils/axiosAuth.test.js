import axios from 'axios';
import { installAxiosAuth } from './axiosAuth.js';

const jwt = (h) => `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + h * 3600 }))}.s`;

function client(handler) {
  const instance = axios.create({ adapter: async (config) => handler(config) });
  installAxiosAuth(instance);
  return instance;
}
const reply = (config, status, data = {}, headers = {}) => {
  const response = { data, status, statusText: '', headers, config };
  if (status >= 400) {
    const e = new Error(`HTTP ${status}`);
    e.config = config;
    e.response = response;
    throw e;
  }
  return response;
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('access_token', jwt(1));
  localStorage.setItem('refresh_token', 'r1');
  global.fetch = jest.fn();
  delete navigator.locks;
});

test('attaches the current token to each request', async () => {
  const seen = [];
  const api = client((c) => { seen.push(c.headers.Authorization); return reply(c, 200); });
  await api.get('/x');
  expect(seen[0]).toBe(`Bearer ${localStorage.getItem('access_token')}`);
});

test('a 401 triggers one refresh and a retry with the new token', async () => {
  const newToken = jwt(2);
  fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ access_token: newToken, refresh_token: 'r2' }) });
  let calls = 0;
  const api = client((c) => { calls += 1; return calls === 1 ? reply(c, 401) : reply(c, 200, { auth: c.headers.Authorization }); });
  const out = await api.get('/protected');
  expect(out.data.auth).toBe(`Bearer ${newToken}`);
  expect(calls).toBe(2);
});

test('a wrong-password 401 from login is not treated as an expired session', async () => {
  const api = client((c) => reply(c, 401));
  await expect(api.post('/api/v1/auth/login', {})).rejects.toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

test('a second 401 after refreshing is returned, not retried forever', async () => {
  fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ access_token: jwt(2), refresh_token: 'r2' }) });
  let calls = 0;
  const api = client((c) => { calls += 1; return reply(c, 401); });
  await expect(api.get('/protected')).rejects.toBeTruthy();
  expect(calls).toBe(2);
});

test('a 429 announces the wait', async () => {
  const seen = [];
  window.addEventListener('vf:rate-limited', (e) => seen.push(e.detail.retryAfter));
  const api = client((c) => reply(c, 429, {}, { 'retry-after': '30' }));
  await expect(api.get('/x')).rejects.toBeTruthy();
  expect(seen).toContain(30);
});
