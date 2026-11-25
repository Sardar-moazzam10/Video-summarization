/**
 * Regression reproduced live in the browser before the fix: a rejected admin
 * username change (409 "Username already taken") showed a green
 * "Updated successfully" message.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useLocation: () => ({ pathname: '/admin-account-info' }),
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
import AdminAccountInfoPage from './AdminAccountInfoPage.js';

const respond = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

test('a rejected admin username change is shown as an error, not as success', async () => {
  localStorage.setItem('user', JSON.stringify({ username: 'qa_other', role: 'admin' }));
  authenticatedFetch.mockImplementation((url) => {
    if (url.includes('/user/update/')) return respond(409, { detail: 'Username already taken' });
    return respond(200, { firstName: 'QA', lastName: 'Other', username: 'qa_other', email: 'qa_other@example.com' });
  });
  render(<AdminAccountInfoPage />);

  const usernameInput = await screen.findByDisplayValue('qa_other');
  fireEvent.change(usernameInput, { target: { value: 'qa_tester' } });
  fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

  const message = await screen.findByText('Username already taken');
  expect(message.className).not.toMatch(/success/);
  expect(screen.queryByText('Updated successfully')).not.toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('user')).username).toBe('qa_other');
});

test('a refused admin delete (wrong password) keeps the admin signed in and shows why', async () => {
  localStorage.setItem('user', JSON.stringify({ username: 'qa_other', role: 'admin' }));
  localStorage.setItem('access_token', 'token-abc');
  authenticatedFetch.mockImplementation((url, options = {}) => {
    if (url.includes('/user/delete/')) return respond(400, { success: false, message: 'Incorrect password' });
    return respond(200, { firstName: 'QA', lastName: 'Other', username: 'qa_other', email: 'qa_other@example.com' });
  });
  render(<AdminAccountInfoPage />);
  await screen.findByDisplayValue('qa_other');

  fireEvent.click(screen.getByRole('button', { name: /Delete My Account/i }));
  const confirm = await screen.findByRole('button', { name: /Yes, Delete My Account/i });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Confirm with your password/i), { target: { value: 'wrong-pass' } });
  // The motion mock remounts on every render, so look the button up again.
  fireEvent.click(screen.getByRole('button', { name: /Yes, Delete My Account/i }));

  expect(await screen.findByText('Incorrect password')).toBeInTheDocument();
  expect(localStorage.getItem('access_token')).toBe('token-abc');
});
