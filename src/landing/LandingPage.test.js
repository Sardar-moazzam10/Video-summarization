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
        <Route path="/transcript-viewer" element={<div>transcript page</div>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => localStorage.clear());

test('Dashboard button opens the existing Search page', async () => {
  renderLanding();
  const header = screen.getByRole('banner');
  userEvent.click(within(header).getByRole('button', { name: 'Dashboard' }));
  expect(await screen.findByText('search page')).toBeInTheDocument();
});

test('Log in button opens the existing login page and is hidden once logged in', async () => {
  const { unmount } = renderLanding();
  userEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Log in' }));
  expect(await screen.findByText('login page')).toBeInTheDocument();
  unmount();

  localStorage.setItem('user', JSON.stringify({ username: 'x' }));
  renderLanding();
  expect(within(screen.getByRole('banner')).queryByRole('button', { name: 'Log in' })).toBeNull();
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
