/**
 * Regression reproduced live in the browser before the fix: "Watch" and
 * "More on this Topic" navigated to /video-player with the video only in
 * router state, so the same link opened in a new tab or shared showed
 * "No video selected". The video id must be in the URL.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockNavigate = jest.fn();
let mockParams = {};
let mockLocation = { state: {} };

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => mockParams,
  useLocation: () => mockLocation,
}));

jest.mock('framer-motion', () => {
  const React = require('react');
  const passthrough = (tag) =>
    React.forwardRef(({ children, initial, animate, exit, transition, whileHover, whileTap, layout, ...rest }, ref) =>
      React.createElement(tag, { ...rest, ref }, children)
    );
  return {
    motion: new Proxy({}, { get: (_, tag) => passthrough(tag) }),
    AnimatePresence: ({ children }) => children,
  };
});

jest.mock('./components/rights/RightsBadge.jsx', () => () => null);
jest.mock('./config/api.js', () => ({
  API_BASE_URL: 'http://localhost:8000',
  authenticatedFetch: jest.fn(),
}));

import { authenticatedFetch } from './config/api.js';
import VideoCard from './VideoCard.js';
import VideoPlayerPage from './VideoPlayerPage.js';

const video = (id, title) => ({ id: { videoId: id }, snippet: { title, channelTitle: 'QA', thumbnails: { medium: { url: 'x.jpg' } } } });

beforeEach(() => {
  // CRA resets mock implementations between tests, so set them here.
  authenticatedFetch.mockImplementation(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
  mockNavigate.mockClear();
  localStorage.setItem('user', JSON.stringify({ username: 'qa_tester' }));
  global.fetch = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }));
});

test('VideoCard "Watch" puts the video id in the URL', async () => {
  const v = video('nm1TxQj9IsQ', 'Master Your Sleep');
  render(<VideoCard video={v} videosList={[v]} />);

  fireEvent.click(screen.getByRole('button', { name: /watch/i }));

  // VideoCard saves history, then navigates after a short delay.
  await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(
    '/video-player/nm1TxQj9IsQ', expect.objectContaining({ state: expect.any(Object) }),
  ), { timeout: 2000 });
});

test('"More on this Topic" puts the clicked video id in the URL', () => {
  const current = video('nm1TxQj9IsQ', 'Master Your Sleep');
  const other = video('h2aWYjSA1Jc', 'Sleep Toolkit');
  mockParams = { videoId: 'nm1TxQj9IsQ' };
  mockLocation = { state: { video: current, videosList: [current, other] } };
  render(<VideoPlayerPage />);

  fireEvent.click(screen.getByText('Sleep Toolkit'));

  expect(mockNavigate).toHaveBeenCalledWith('/video-player/h2aWYjSA1Jc', expect.objectContaining({ state: expect.any(Object) }));
});
