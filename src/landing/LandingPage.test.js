import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import LandingPage from './LandingPage.jsx';

const renderLanding = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/search-by-title" element={<div>search page</div>} />
        <Route path="/login" element={<div>login page</div>} />
        <Route path="/signup" element={<div>signup page</div>} />
        <Route path="/transcript-viewer" element={<div>transcript page</div>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => localStorage.clear());

const signIn = (secondsLeft = 3600) => {
  localStorage.setItem('user', JSON.stringify({ username: 'x', role: 'user' }));
  localStorage.setItem('access_token', `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsLeft }))}.s`);
};
const headerButtons = () => within(screen.getByRole('banner')).getAllByRole('button').map((b) => b.textContent).filter(Boolean);

test('a visitor sees only "Get started", which opens sign-up', async () => {
  renderLanding();
  expect(headerButtons()).toEqual(['Get started']);
  userEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Get started' }));
  expect(await screen.findByText('signup page')).toBeInTheDocument();
});

test('a signed-in user sees only "Dashboard", which opens the app', async () => {
  signIn();
  renderLanding();
  expect(headerButtons()).toEqual(['Dashboard']);
  expect(screen.queryByRole('button', { name: 'Log in' })).toBeNull();
  userEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Dashboard' }));
  expect(await screen.findByText('search page')).toBeInTheDocument();
});

test('an expired session is treated as a visitor', () => {
  signIn(-60);
  renderLanding();
  expect(headerButtons()).toEqual(['Get started']);
});

test('feature links go to the existing routes', async () => {
  renderLanding();
  userEvent.click(screen.getByRole('link', { name: /Extract text/ }));
  expect(await screen.findByText('transcript page')).toBeInTheDocument();
});

test('renders every section and the footer', () => {
  renderLanding();
  ['feat', 'outs', 'how', 'faq'].forEach((id) => expect(document.getElementById(id)).not.toBeNull());
  expect(screen.getByRole('contentinfo')).toHaveTextContent('2026 VidFusion. All rights reserved.');
});

test('FAQ items open one at a time', async () => {
  renderLanding();
  const first = screen.getByRole('button', { name: /Which videos can I use/ });
  const second = screen.getByRole('button', { name: /Can I trust the summaries/ });
  userEvent.click(first);
  await waitFor(() => expect(first).toHaveAttribute('aria-expanded', 'true'));
  userEvent.click(second);
  await waitFor(() => expect(second).toHaveAttribute('aria-expanded', 'true'));
  expect(first).toHaveAttribute('aria-expanded', 'false');
});
