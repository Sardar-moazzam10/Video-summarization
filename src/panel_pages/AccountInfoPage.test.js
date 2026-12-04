/**
 * Regressions reproduced live in the browser before the fix:
 *  - a rejected username change (409 "Username already taken") still wrote the
 *    new name into localStorage and reloaded, leaving the user stuck as someone
 *    else with an empty Account page;
 *  - a rejected account delete (403) still logged the user out silently.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ pathname: '/account-info' }),
  // The Settings tab strip renders router links.
  Link: ({ to, children, ...rest }) => <a href={to} {...rest}>{children}</a>,
}));

jest.mock('framer-motion', () => {
  const React = require('react');
  const passthrough = (tag) =>
    React.forwardRef(({ children, initial, animate, exit, transition, whileHover, whileTap, ...rest }, ref) =>
      React.createElement(tag, { ...rest, ref }, children)
    );
  return {
    motion: new Proxy({}, { get: (_, tag) => passthrough(tag) }),
    AnimatePresence: ({ children }) => children,
  };
});

jest.mock('../config/api.js', () => ({
  API_BASE_URL: 'http://localhost:8000',
  authenticatedFetch: jest.fn(),
}));

import { authenticatedFetch } from '../config/api.js';
import AccountInfoPage from './AccountInfoPage.js';

const respond = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

const PROFILE = { firstName: 'QA', lastName: 'Tester', username: 'qa_tester', email: 'qa_tester@example.com' };
let reloadSpy;
let hrefSetter;

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('user', JSON.stringify({ username: 'qa_tester', role: 'user' }));
  localStorage.setItem('access_token', 'token-123');
  reloadSpy = jest.fn();
  hrefSetter = jest.fn();
  delete window.location;
  window.location = { reload: reloadSpy, pathname: '/account-info', set href(v) { hrefSetter(v); } };
});

function mockApi({ update, remove }) {
  authenticatedFetch.mockImplementation((url, options = {}) => {
    if (url.includes('/user/update/')) return update();
    if (url.includes('/user/delete/')) return remove();
    if (options.method === undefined) return respond(200, PROFILE);
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

test('a rejected username change shows the server error and keeps the real username', async () => {
  mockApi({ update: () => respond(409, { detail: 'Username already taken' }), remove: () => respond(200, {}) });
  render(<AccountInfoPage />);

  const usernameInput = await screen.findByDisplayValue('qa_tester');
  fireEvent.change(usernameInput, { target: { value: 'qa_other' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

  expect(await screen.findByText('Username already taken')).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('user')).username).toBe('qa_tester');
  expect(reloadSpy).not.toHaveBeenCalled();
  expect(screen.queryByText(/Updated successfully/)).not.toBeInTheDocument();
});

test('a successful username change adopts the name the server confirms', async () => {
  mockApi({
    update: () => respond(200, { success: true, message: 'User updated successfully', newUsername: 'qa_renamed' }),
    remove: () => respond(200, {}),
  });
  render(<AccountInfoPage />);

  const usernameInput = await screen.findByDisplayValue('qa_tester');
  fireEvent.change(usernameInput, { target: { value: 'qa_renamed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

  await waitFor(() => expect(reloadSpy).toHaveBeenCalled());
  expect(JSON.parse(localStorage.getItem('user')).username).toBe('qa_renamed');
});

test('a rejected account delete keeps the user logged in and explains why', async () => {
  mockApi({ update: () => respond(200, {}), remove: () => respond(403, { detail: 'You cannot delete this account' }) });
  render(<AccountInfoPage />);
  await screen.findByDisplayValue('qa_tester');

  fireEvent.click(screen.getByRole('button', { name: /Delete My Account/i }));
  fireEvent.change(await screen.findByLabelText(/Confirm with your password/i), { target: { value: 'whatever-1' } });
  fireEvent.click(await screen.findByRole('button', { name: /Yes, Delete My Account/i }));

  expect(await screen.findByText('You cannot delete this account')).toBeInTheDocument();
  expect(localStorage.getItem('access_token')).toBe('token-123');
  expect(hrefSetter).not.toHaveBeenCalled();
});

test('deleting needs the password, sends it, and a wrong one keeps the user signed in', async () => {
  const remove = jest.fn(() => respond(400, { success: false, message: 'Incorrect password' }));
  mockApi({ update: () => respond(200, {}), remove });
  render(<AccountInfoPage />);
  await screen.findByDisplayValue('qa_tester');

  fireEvent.click(screen.getByRole('button', { name: /Delete My Account/i }));
  const confirm = await screen.findByRole('button', { name: /Yes, Delete My Account/i });
  expect(confirm).toBeDisabled(); // no password typed yet

  fireEvent.change(screen.getByLabelText(/Confirm with your password/i), { target: { value: 'wrong-pass' } });
  fireEvent.click(confirm);

  expect(await screen.findByText('Incorrect password')).toBeInTheDocument();
  expect(JSON.parse(authenticatedFetch.mock.calls.find(([u]) => u.includes('/user/delete/'))[1].body)).toEqual({ password: 'wrong-pass' });
  expect(localStorage.getItem('access_token')).toBe('token-123');
  expect(hrefSetter).not.toHaveBeenCalled();
});

test('changing the email asks for the current password and sends it', async () => {
  localStorage.setItem('user', JSON.stringify({ username: 'qa_tester' }));
  authenticatedFetch.mockReset();
  authenticatedFetch.mockImplementation((url) => {
    if (url.includes('/user/update/')) return respond(200, { message: 'User updated successfully', newUsername: 'qa_tester' });
    return respond(200, PROFILE);
  });
  render(<AccountInfoPage />);
  const email = await screen.findByDisplayValue('qa_tester@example.com');
  expect(screen.queryByLabelText('Current password')).toBeNull();

  fireEvent.change(email, { target: { value: 'new@example.com' } });
  const save = screen.getByRole('button', { name: /Save Changes/i });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'my-pass-123' } });
  fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

  await screen.findByText('User updated successfully');
  const put = authenticatedFetch.mock.calls.find(([u]) => u.includes('/user/update/'));
  expect(JSON.parse(put[1].body)).toMatchObject({ email: 'new@example.com', currentPassword: 'my-pass-123' });
  expect(screen.queryByLabelText('Current password')).toBeNull();
});
