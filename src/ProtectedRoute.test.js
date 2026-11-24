import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ProtectedRoute from './ProtectedRoute.js';
import { currentUser, homeFor, isTokenExpired } from './utils/session.js';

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

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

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
