import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import TranscriptViewer from './TranscriptViewer';
import { fetchTranscript } from './api.js';
import { authenticatedFetch } from './config/api.js';
import { fetchVideos } from './youtubeApi.js';

jest.mock('./youtubeApi.js', () => ({ fetchVideos: jest.fn() }));

jest.mock('./api.js', () => ({ fetchTranscript: jest.fn() }));
jest.mock('./config/api.js', () => ({
  ...jest.requireActual('./config/api.js'),
  authenticatedFetch: jest.fn(),
}));

const LINES = [
  { start: 0, text: 'Hello world' },
  { start: 65, text: 'Second line' },
];

const renderAt = (path = '/transcript-viewer') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/transcript-viewer" element={<TranscriptViewer />} />
        <Route path="/transcript-viewer/:videoId" element={<TranscriptViewer />} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  fetchTranscript.mockResolvedValue(LINES);
  authenticatedFetch.mockResolvedValue({ ok: true });
});

test('fetching shows timestamped entries and logs a transcript-view history item', async () => {
  localStorage.setItem('user', JSON.stringify({ username: 'qa' }));
  renderAt();
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'abc123{enter}');
  expect(await screen.findByText('Hello world')).toBeInTheDocument();
  expect(fetchTranscript).toHaveBeenCalledWith('abc123');
  expect(screen.getByText('00:01:05')).toBeInTheDocument();
  expect(screen.getByText('2 entries')).toBeInTheDocument();

  // The start screen also reads the history (a GET) for its recent-transcripts row.
  const writes = () => authenticatedFetch.mock.calls.filter(([, init]) => init?.method === 'POST');
  await waitFor(() => expect(writes()).toHaveLength(1));
  const [url, init] = writes()[0];
  expect(url).toMatch(/\/api\/v1\/auth\/user-history$/);
  const body = JSON.parse(init.body);
  expect(body).toMatchObject({ username: 'qa', type: 'transcript-view', videoId: 'abc123' });
});

test('no history is written when logged out', async () => {
  renderAt();
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'abc{enter}');
  await screen.findByText('Hello world');
  expect(authenticatedFetch).not.toHaveBeenCalled();
});

test('the :videoId route param is decoded and fetched on arrival', async () => {
  renderAt('/transcript-viewer/https%3A%2F%2Fyoutu.be%2Fxyz');
  expect(await screen.findByText('Hello world')).toBeInTheDocument();
  expect(fetchTranscript).toHaveBeenCalledWith('https://youtu.be/xyz');
});

test('blank input and empty transcript each show a message', async () => {
  renderAt();
  userEvent.click(screen.getByRole('button', { name: /Fetch Transcript/ }));
  expect(await screen.findByText('Please enter a valid video ID.')).toBeInTheDocument();
  expect(fetchTranscript).not.toHaveBeenCalled();

  fetchTranscript.mockResolvedValueOnce([]);
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'none{enter}');
  expect(await screen.findByText('No transcript available.')).toBeInTheDocument();
});

test('a thrown fetch error is shown, not swallowed', async () => {
  fetchTranscript.mockRejectedValueOnce(new Error('boom'));
  renderAt();
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'bad{enter}');
  expect(await screen.findByText(/^boom$/)).toBeInTheDocument();
});

test('copy puts the plain text on the clipboard', async () => {
  const writeText = jest.fn().mockResolvedValue();
  Object.assign(navigator, { clipboard: { writeText } });
  renderAt();
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'abc{enter}');
  await screen.findByText('Hello world');
  userEvent.click(screen.getByRole('button', { name: /^Copy/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Hello world\nSecond line'));
});

test('download buttons produce the plain and the timestamped files', async () => {
  const blobs = [];
  global.URL.createObjectURL = jest.fn((b) => { blobs.push(b); return 'blob:x'; });
  const names = [];
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { names.push(this.download); });
  renderAt();
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'abc{enter}');
  await screen.findByText('Hello world');
  userEvent.click(screen.getByRole('button', { name: /^Download/ }));
  userEvent.click(screen.getByRole('button', { name: /With Timestamps/ }));
  await waitFor(() => expect(names).toEqual(['transcript_abc.txt', 'transcript_with_timestamps_abc.txt']));
  const read = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsText(b); });
  expect(await read(blobs[1])).toBe('00:00:00 - Hello world\n00:01:05 - Second line');
  click.mockRestore();
});

const found = [
  { id: { videoId: 'v1' }, snippet: { title: 'First video', channelTitle: 'Chan A', thumbnails: {} } },
  { id: { videoId: 'v2' }, snippet: { title: 'Second video', channelTitle: 'Chan B', thumbnails: {} } },
];

const searchFor = async (text = 'ml') => {
  userEvent.click(screen.getByRole('tab', { name: 'Search videos' }));
  userEvent.type(await screen.findByLabelText('Search YouTube'), `${text}{enter}`);
  return screen.findByText('First video');
};

test('search mode lists videos using the existing search call', async () => {
  fetchVideos.mockResolvedValue(found);
  renderAt();
  await searchFor('ml');
  expect(fetchVideos).toHaveBeenCalledWith('ml');
  expect(screen.getByText('2 videos found')).toBeInTheDocument();
});

test('search failure is shown', async () => {
  fetchVideos.mockRejectedValue(new Error('quota reached'));
  renderAt();
  userEvent.click(screen.getByRole('tab', { name: 'Search videos' }));
  userEvent.type(await screen.findByLabelText('Search YouTube'), 'x{enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('quota reached');
});

test('Copy link copies the watch URL', async () => {
  fetchVideos.mockResolvedValue(found);
  const writeText = jest.fn().mockResolvedValue();
  Object.assign(navigator, { clipboard: { writeText } });
  renderAt();
  await searchFor();
  userEvent.click(screen.getAllByRole('button', { name: 'Copy link' })[1]);
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://www.youtube.com/watch?v=v2'));
});

test('Watch opens an embedded player dialog that Escape closes', async () => {
  fetchVideos.mockResolvedValue(found);
  renderAt();
  await searchFor();
  userEvent.click(screen.getAllByRole('button', { name: 'Watch' })[0]);
  const dialog = await screen.findByRole('dialog');
  expect(dialog.querySelector('iframe')).toHaveAttribute('src', 'https://www.youtube.com/embed/v1');
  userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('Get transcript switches to the transcript view and fetches that video', async () => {
  fetchVideos.mockResolvedValue(found);
  renderAt();
  await searchFor();
  userEvent.click(screen.getAllByRole('button', { name: 'Get transcript' })[0]);
  expect(await screen.findByText('Hello world')).toBeInTheDocument();
  expect(fetchTranscript).toHaveBeenCalledWith('v1');
});

// A pasted link must not leak into file names or the Library: the server
// resolves it to the video's ID and returns that on every line.
test('a pasted link is saved and downloaded under the video ID', async () => {
  localStorage.setItem('user', JSON.stringify({ username: 'qa' }));
  fetchTranscript.mockResolvedValue([
    { start: 0, text: 'which means I had to write\na lot of papers.', source_video_id: 'arj7oStGLkU' },
  ]);
  global.URL.createObjectURL = jest.fn((b) => { blobsSeen.push(b); return 'blob:x'; });
  const blobsSeen = [];
  const names = [];
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { names.push(this.download); });
  renderAt();
  userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'https://www.youtube.com/watch?v=arj7oStGLkU&t=30s{enter}');
  await screen.findByText(/which means I had to write/);

  const writes = () => authenticatedFetch.mock.calls.filter(([, init]) => init?.method === 'POST');
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(writes()[0][1].body).videoId).toBe('arj7oStGLkU');

  userEvent.click(screen.getByRole('button', { name: /With Timestamps/ }));
  await waitFor(() => expect(names).toEqual(['transcript_with_timestamps_arj7oStGLkU.txt']));
  const read = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsText(b); });
  // A caption's own line break would leave a line with no timestamp.
  expect(await read(blobsSeen[0])).toBe('00:00:00 - which means I had to write a lot of papers.');
  click.mockRestore();
});

// Without captions the server transcribes the audio, which took over three
// minutes in testing; a bare spinner that long looks frozen.
test('a slow fetch explains that transcribing from audio takes a few minutes', async () => {
  jest.useFakeTimers();
  try {
    fetchTranscript.mockReturnValue(new Promise(() => {}));
    renderAt();
    userEvent.type(screen.getByPlaceholderText(/YouTube Video ID or URL/), 'arj7oStGLkU{enter}');
    expect(await screen.findByText(/Fetching transcript/)).toBeInTheDocument();
    expect(screen.queryByText(/from their audio/)).toBeNull();
    act(() => { jest.advanceTimersByTime(10000); });
    expect(screen.getByText(/from their audio, which can take a few minutes/)).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});
