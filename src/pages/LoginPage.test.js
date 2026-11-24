/**
 * Reproduced live in QA: with the API unreachable (connection refused) the page
 * said "Login failed. Please check your credentials.", sending users to reset a
 * password that was never the problem.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import axios from 'axios';

jest.mock('axios');
jest.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  useNavigate: () => jest.fn(),
  useLocation: () => ({ pathname: '/login', search: '', state: null }),
}));
jest.mock('framer-motion', () => {
  const React = require('react');
  const passthrough = (tag) =>
    React.forwardRef(({ children, initial, animate, exit, transition, whileHover, whileTap, ...rest }, ref) =>
      React.createElement(tag, { ...rest, ref }, children)
    );
  return { motion: new Proxy({}, { get: (_, tag) => passthrough(tag) }), AnimatePresence: ({ children }) => children };
});

import LoginPage from './LoginPage.js';

const submit = async () => {
  render(<LoginPage />);
  fireEvent.change(screen.getByPlaceholderText('Enter your email or username'), { target: { value: 'qa@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('Enter your password'), { target: { value: 'pw' } });
  fireEvent.click(screen.getByRole('button', { name: /log ?in|sign ?in/i }));
};

test('an unreachable API is reported as a connection problem, not bad credentials', async () => {
  axios.post.mockRejectedValue(new Error('Network Error')); // no error.response
  await submit();
  expect(await screen.findByText(/can't reach the server/i)).toBeInTheDocument();
  expect(screen.queryByText(/check your credentials/i)).not.toBeInTheDocument();
});

test('a real 401 still tells the user the credentials are wrong', async () => {
  axios.post.mockRejectedValue({ response: { status: 401, data: {} } });
  await submit();
  await waitFor(() => expect(screen.getByText(/check your credentials/i)).toBeInTheDocument());
});

test('a rate-limit 429 shows the server message', async () => {
  axios.post.mockRejectedValue({ response: { status: 429, data: { detail: 'Too many sign-in attempts. Please wait a minute.' } } });
  await submit();
  expect(await screen.findByText(/too many sign-in attempts/i)).toBeInTheDocument();
});
