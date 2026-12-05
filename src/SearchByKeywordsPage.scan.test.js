import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SearchByKeywordsPage from './SearchByKeywordsPage';
import { fetchVideos } from './youtubeApi.js';
import { fetchTranscript } from './youtubeTranscript.mjs';

jest.mock('./youtubeApi.js', () => ({ fetchVideos: jest.fn(), fetchRecommended: jest.fn().mockResolvedValue(null) }));
jest.mock('./youtubeTranscript.mjs', () => ({
  ...jest.requireActual('./youtubeTranscript.mjs'),
  fetchTranscript: jest.fn(),
}));
jest.mock('./config/api.js', () => ({
  ...jest.requireActual('./config/api.js'),
  authenticatedFetch: jest.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }),
}));
jest.mock('./context/ToastContext.jsx', () => ({ useToast: () => ({ showToast: jest.fn(), addToast: jest.fn() }) }));
jest.mock('./components/merge/MultiSelectBar.jsx', () => () => null);
jest.mock('./components/ui/RecentWork.jsx', () => () => null);
jest.mock('./components/ui/KeywordIdeas.jsx', () => () => null);
jest.mock('framer-motion', () => {
  const React = require('react');
  const passthrough = (tag) => React.forwardRef(({ children, initial, animate, exit, transition, whileHover, whileTap, layout, ...rest }, ref) =>
    React.createElement(tag, { ...rest, ref }, children));
  return { motion: new Proxy({}, { get: (_, tag) => passthrough(tag) }), AnimatePresence: ({ children }) => children };
});

const video = (id) => ({ id: { videoId: id }, snippet: { title: `Video ${id}`, channelTitle: 'C', thumbnails: {} } });

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

// With one match and nine videos YouTube refused, the page showed only the
// match: nothing said the other nine were never checked.
test('results say how many videos were checked and how many could not be', async () => {
  fetchVideos.mockResolvedValue([video('aaaaaaaaaaa'), video('bbbbbbbbbbb'), video('ccccccccccc')]);
  fetchTranscript.mockImplementation((id) => {
    if (id === 'aaaaaaaaaaa') return Promise.resolve([{ start: 10, duration: 3, text: 'inflation went up' }]);
    if (id === 'bbbbbbbbbbb') return Promise.resolve([{ start: 5, duration: 3, text: 'nothing relevant here' }]);
    return Promise.reject(Object.assign(new Error("YouTube didn't answer"), { status: 503 }));
  });
  render(
    <MemoryRouter initialEntries={['/search-by-keywords']}>
      <Routes>
        <Route path="/search-by-keywords" element={<SearchByKeywordsPage />} />
        <Route path="/search/:query" element={<SearchByKeywordsPage />} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.change(screen.getByPlaceholderText(/Try searching/), { target: { value: 'inflation' } });
  userEvent.click(screen.getByRole('button', { name: 'Search' }));

  expect(await screen.findByText(/Found in 1 of 3 videos/)).toBeInTheDocument();
  expect(screen.getByText(/1 couldn't be checked because YouTube didn't answer/)).toBeInTheDocument();
});
