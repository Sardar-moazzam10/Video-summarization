import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import SuggestedPodcastsPage from './SuggestedPodcastsPage';
import { ToastProvider } from './context/ToastContext.jsx';
import { fetchVideos } from './youtubeApi.js';

jest.mock('./youtubeApi.js', () => ({ fetchVideos: jest.fn() }));

// Orchestration only: the real cards and selection bar have their own behaviour.
jest.mock('./VideoList.js', () => ({ videos, selectedVideoIds, onToggleSelectForMerge }) => (
  <ul>
    {videos.map((v) => (
      <li key={v.id}>
        <button onClick={() => onToggleSelectForMerge(v.id)}>
          {selectedVideoIds.includes(v.id) ? 'selected ' : 'pick '}{v.id}
        </button>
      </li>
    ))}
  </ul>
));
jest.mock('./components/merge/MultiSelectBar.jsx', () => ({ selectedVideos, onMerge }) => (
  <div>
    <span data-testid="count">{selectedVideos.length}</span>
    <button onClick={() => onMerge(7)}>do-merge</button>
  </div>
));

const vids = (n) => Array.from({ length: n }, (_, i) => ({ id: `v${i + 1}`, snippet: { title: `T${i + 1}` } }));

const renderPage = (state) =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[{ pathname: '/suggested-podcasts', state }]}>
        <Routes>
          <Route path="/suggested-podcasts" element={<SuggestedPodcastsPage />} />
          <Route path="/merged-player/:id" element={<div>player page</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  );

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('access_token', 'tok');
  fetchVideos.mockResolvedValue(vids(6));
});
afterEach(() => { delete global.fetch; });

test('topic click fetches long-form podcast results and shows them', async () => {
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Science/ }));
  expect(await screen.findByText('pick v1')).toBeInTheDocument();
  expect(fetchVideos).toHaveBeenCalledWith('Science', { appendPodcast: true, duration: 'long' });
});

test('location.state.topic loads that topic on arrival', async () => {
  renderPage({ topic: 'Music' });
  expect(await screen.findByText('pick v1')).toBeInTheDocument();
  expect(fetchVideos).toHaveBeenCalledWith('Music', { appendPodcast: true, duration: 'long' });
});

test('custom topic works with Enter and with the Search button', async () => {
  renderPage();
  const box = screen.getByPlaceholderText(/Search any topic/);
  userEvent.type(box, '  quantum  {enter}');
  await waitFor(() => expect(fetchVideos).toHaveBeenCalledWith('quantum', { appendPodcast: true, duration: 'long' }));
  expect(box).toHaveValue('');

  userEvent.type(box, 'chess');
  userEvent.click(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(fetchVideos).toHaveBeenCalledWith('chess', { appendPodcast: true, duration: 'long' }));
});

test('empty result and failed fetch each show a message', async () => {
  fetchVideos.mockResolvedValueOnce([]);
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Health/ }));
  expect(await screen.findByText(/No videos found for "Health"/)).toBeInTheDocument();

  fetchVideos.mockRejectedValueOnce(new Error());
  userEvent.click(screen.getByRole('button', { name: /Sports/ }));
  expect(await screen.findByText(/Failed to fetch videos/)).toBeInTheDocument();
});

test('selection is capped at the overall limit (3) and a toast explains why', async () => {
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Science/ }));
  await screen.findByText('pick v1');
  for (let i = 1; i <= 3; i += 1) {
    userEvent.click(screen.getByText(`pick v${i}`));
    await screen.findByText(`selected v${i}`);
  }
  userEvent.click(screen.getByText('pick v4'));
  await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('3'));
  expect(await screen.findByText(/up to 3 videos/)).toBeInTheDocument();
});

test('merge posts the selected ids with the chosen duration and opens the player', async () => {
  global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ job_id: 'job9' }) });
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Science/ }));
  await screen.findByText('pick v1');
  userEvent.click(screen.getByText('pick v1'));
  await screen.findByText('selected v1');
  userEvent.click(screen.getByText('pick v2'));
  await screen.findByText('selected v2');
  userEvent.click(screen.getByText('do-merge'));

  expect(await screen.findByText('player page')).toBeInTheDocument();
  const [url, init] = global.fetch.mock.calls.find(([u]) => /\/api\/v1\/merge$/.test(u));
  expect(url).toMatch(/\/api\/v1\/merge$/);
  expect(init.headers.Authorization).toBe('Bearer tok');
  expect(JSON.parse(init.body)).toEqual({
    video_ids: ['v1', 'v2'],
    target_duration_minutes: 7,
    generate_audio: false,
    generate_video: true,
    origin: 'discover',
  });
});

test('picking a new topic clears the previous selection', async () => {
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Science/ }));
  await screen.findByText('pick v1');
  userEvent.click(screen.getByText('pick v1'));
  await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('1'));
  userEvent.click(screen.getByRole('button', { name: /Music/ }));
  await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('0'));
});

// "Please try again" was wrong when the reason was the daily search
// allowance; the reason fetchVideos gives is shown instead.
test('a failed fetch shows the reason it failed', async () => {
  fetchVideos.mockRejectedValueOnce(new Error("You've used today's 30 new searches."));
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Business/ }));
  expect(await screen.findByText("You've used today's 30 new searches.")).toBeInTheDocument();
});

// Discover started the job straight away; a video without captions then
// failed the whole summary minutes later. It now checks first, like Search.
test('videos without captions are caught before the summary starts', async () => {
  const preflight = {
    can_merge: false, ready_count: 1, ready_video_ids: ['v1'], unavailable_video_ids: ['v2'],
    sources: { v1: { ready: true }, v2: { ready: false, error: 'No captions found', error_code: 'TRANSCRIPT_UNAVAILABLE' } },
  };
  global.fetch = jest.fn((url) => Promise.resolve(/preflight$/.test(url)
    ? { ok: true, status: 200, json: async () => preflight }
    : { ok: true, status: 200, json: async () => ({ job_id: 'job9' }) }));
  renderPage();
  userEvent.click(screen.getByRole('button', { name: /Science/ }));
  await screen.findByText('pick v1');
  userEvent.click(screen.getByText('pick v1'));
  await screen.findByText('selected v1');
  userEvent.click(screen.getByText('pick v2'));
  await screen.findByText('selected v2');
  userEvent.click(screen.getByText('do-merge'));

  expect(await screen.findByRole('dialog')).toHaveTextContent("Some videos can't be summarized");
  expect(global.fetch.mock.calls.some(([u]) => /\/api\/v1\/merge$/.test(u))).toBe(false);

  userEvent.click(screen.getByRole('button', { name: 'Continue with 1 video' }));
  expect(await screen.findByText('player page')).toBeInTheDocument();
  const [, init] = global.fetch.mock.calls.find(([u]) => /\/api\/v1\/merge$/.test(u));
  expect(JSON.parse(init.body)).toMatchObject({ video_ids: ['v1'], allow_partial_sources: true, origin: 'discover' });
});
