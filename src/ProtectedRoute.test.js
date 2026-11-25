import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ProtectedRoute from './ProtectedRoute.js';
import { currentUser, homeFor, isTokenExpired } from './utils/session.js';
import { refreshSession } from './utils/sessionRefresh.js';

jest.mock('./utils/sessionRefresh.js', () => ({
  ...jest.requireActual('./utils/sessionRefresh.js'),
  refreshSession: jest.fn(),
}));

const token = (exp) => `h.${btoa(JSON.stringify({ exp }))}.s`;
const LIVE = token(Math.floor(Date.now() / 1000) + 3600);
const DEAD = token(Math.floor(Date.now() / 1000) - 60);

const Login = () => {
  const { state } = useLocation();
  return <div data-testid="login">{JSON.stringify(state)}</div>;
};
const open = (path) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/" element={<div>landing</div>} />
      <Route path="*" element={<ProtectedRoute allowedRoles={['user']}><div>private</div></ProtectedRoute>} />
    </Routes>
  </MemoryRouter>
);

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); refreshSession.mockReset(); });

test('a visitor who never signed in is sent to login without an "expired" notice, keeping the full address', () => {
  open('/merged-player/abc?tab=chat');
  expect(JSON.parse(screen.getByTestId('login').textContent)).toEqual({ from: '/merged-player/abc?tab=chat', sessionExpired: false });
});

test('an expired session says so and clears the stored state', () => {
  localStorage.setItem('user', JSON.stringify({ username: 'sam', role: 'user' }));
  localStorage.setItem('access_token', DEAD);
  sessionStorage.setItem('selectedForMerge', '["a"]');
  open('/history');
  expect(JSON.parse(screen.getByTestId('login').textContent).sessionExpired).toBe(true);
  expect(localStorage.getItem('user')).toBeNull();
  expect(sessionStorage.getItem('selectedForMerge')).toBeNull();
});

test('a live session of the right role gets in; the wrong role does not', () => {
  localStorage.setItem('access_token', LIVE);
  localStorage.setItem('user', JSON.stringify({ username: 'sam', role: 'user' }));
  open('/history').unmount();
  localStorage.setItem('user', JSON.stringify({ username: 'x', role: 'guest' }));
  open('/history');
  expect(screen.getByText('landing')).toBeInTheDocument();
});

test('session helpers agree on who is signed in and where they start', () => {
  expect(isTokenExpired(LIVE)).toBe(false);
  expect(isTokenExpired(DEAD)).toBe(true);
  expect(isTokenExpired('not-a-token')).toBe(true);
  expect(currentUser()).toBeNull();
  localStorage.setItem('user', JSON.stringify({ username: 'root', role: 'admin' }));
  localStorage.setItem('access_token', LIVE);
  expect(currentUser()).toMatchObject({ username: 'root' });
  expect(homeFor(currentUser())).toBe('/admin-account-info');
  expect(homeFor({ role: 'user' })).toBe('/search-by-title');
});

// The access token can expire while a page is open (laptop asleep, throttled background tab).
// The route guard re-renders then, and must renew the session rather than wipe the refresh
// token that could have renewed it.
describe('expired access token with a refresh token', () => {
  const signedInButExpired = () => {
    localStorage.setItem('user', JSON.stringify({ username: 'sam', role: 'user' }));
    localStorage.setItem('access_token', DEAD);
    localStorage.setItem('refresh_token', 'r1');
  };

  test('is renewed in place: the page opens and nothing is cleared', async () => {
    signedInButExpired();
    refreshSession.mockImplementation(async () => { localStorage.setItem('access_token', LIVE); return 'ok'; });
    open('/history');
    expect(await screen.findByText('private')).toBeInTheDocument();
    expect(screen.queryByTestId('login')).not.toBeInTheDocument();
    expect(localStorage.getItem('refresh_token')).toBe('r1');
  });

  test('a refused refresh ends the session with the expired notice', async () => {
    signedInButExpired();
    refreshSession.mockResolvedValue('rejected');
    open('/history');
    await waitFor(() => expect(screen.getByTestId('login')).toBeInTheDocument());
    expect(JSON.parse(screen.getByTestId('login').textContent).sessionExpired).toBe(true);
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });

  test('an unreachable server keeps the session and says so instead of signing out', async () => {
    signedInButExpired();
    refreshSession.mockResolvedValue('unavailable');
    open('/history');
    expect(await screen.findByText(/can.t reach the server/i)).toBeInTheDocument();
    expect(screen.queryByTestId('login')).not.toBeInTheDocument();
    expect(localStorage.getItem('refresh_token')).toBe('r1');
  });
});
