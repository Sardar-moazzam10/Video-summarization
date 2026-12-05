/**
 * Reproduced in QA: the auth forms' labels were not tied to their inputs, so a
 * screen reader announced an unnamed text box and clicking a label did nothing.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';

jest.mock('axios');
jest.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  Navigate: () => null,
  useNavigate: () => jest.fn(),
  useLocation: () => ({ pathname: '/', search: '', state: null }),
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
import SignupPage from './SignupPage.js';
import ForgotPasswordPage from './ForgotPasswordPage.js';
import ResetPasswordPage from './ResetPasswordPage.js';

const named = (label, autoComplete) => {
  const input = screen.getByLabelText(label);
  expect(input.tagName).toBe('INPUT');
  expect(input).toHaveAttribute('autocomplete', autoComplete);
};

test('login fields are named by their labels', () => {
  render(<LoginPage />);
  named('Email or Username', 'username');
  named('Password', 'current-password');
});

test('signup fields are named by their labels', () => {
  render(<SignupPage />);
  named(/Full Name/, 'name');
  named('Email', 'email');
  named('Password', 'new-password');
});

test('forgot-password field is named by its label', () => {
  render(<ForgotPasswordPage />);
  named('Email Address', 'email');
});

test('reset-password fields are named by their labels', () => {
  sessionStorage.setItem('passwordResetToken', 't');
  render(<ResetPasswordPage />);
  named('New Password', 'new-password');
  named('Confirm Password', 'new-password');
  sessionStorage.clear();
});
