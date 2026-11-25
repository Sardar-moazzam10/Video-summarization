import { startSummary, startReel, askVideo, searchVideos } from './agentActions';
import { fetchVideos } from '../youtubeApi.js';
import { authenticatedFetch } from '../config/api.js';

jest.mock('../config/api.js', () => ({ API_BASE_URL: 'http://api', authenticatedFetch: jest.fn() }));
jest.mock('../youtubeApi.js', () => ({ fetchVideos: jest.fn() }));

const reply = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const bodyOf = (call) => JSON.parse(call[1].body);

beforeEach(() => jest.clearAllMocks());

test('a single video skips preflight and posts the same body the Search page sends', async () => {
  authenticatedFetch.mockReturnValue(reply(200, { job_id: 'j1' }));
  const out = await startSummary({ mode: 'title', term: 'neural nets', videoIds: ['a'], minutes: 10 });
  expect(out).toEqual({ jobId: 'j1' });
  expect(authenticatedFetch).toHaveBeenCalledTimes(1);
  expect(authenticatedFetch.mock.calls[0][0]).toBe('http://api/api/v1/merge');
  expect(bodyOf(authenticatedFetch.mock.calls[0])).toMatchObject({
    video_ids: ['a'], target_duration_minutes: 10, origin: 'search', summary_scope: 'overall', source_scope: 'single',
  });
});

test('keyword mode uses the keyword request', async () => {
  authenticatedFetch.mockReturnValue(reply(200, { job_id: 'j2' }));
  await startSummary({ mode: 'keywords', term: 'sleep, memory', videoIds: ['a'], minutes: 5 });
  expect(bodyOf(authenticatedFetch.mock.calls[0])).toMatchObject({
    origin: 'keyword', summary_scope: 'keyword', selected_keywords: ['sleep', 'memory'],
  });
});

test('several videos are preflighted and unavailable ones block the job', async () => {
  authenticatedFetch.mockReturnValueOnce(reply(200, { can_merge: false, unavailable_video_ids: ['b'] }));
  const out = await startSummary({ mode: 'title', term: 'x', videoIds: ['a', 'b'], minutes: 10 });
  expect(out.error).toMatch(/can’t be used/);
  expect(authenticatedFetch).toHaveBeenCalledTimes(1);
});

test('more than five videos never reaches the network', async () => {
  const out = await startSummary({ mode: 'title', term: 'x', videoIds: ['1', '2', '3', '4', '5', '6'], minutes: 10 });
  expect(out.error).toMatch(/between 1 and 5/);
  expect(authenticatedFetch).not.toHaveBeenCalled();
});

test('a backend refusal comes back as a message, not a job', async () => {
  authenticatedFetch.mockReturnValue(reply(403, { detail: 'Not allowed for this video.' }));
  const out = await startSummary({ mode: 'title', term: 'x', videoIds: ['a'], minutes: 10 });
  expect(out.jobId).toBeUndefined();
  expect(out.error).toBeTruthy();
});

test('a network failure is reported', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  authenticatedFetch.mockRejectedValue(new TypeError('Failed to fetch'));
  expect((await startReel({ videoId: 'a', term: 'x' })).error).toMatch(/Connection error/);
});

test('a bug in our own code is not blamed on the network', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  authenticatedFetch.mockRejectedValue(new Error('something in our code'));
  expect((await startReel({ videoId: 'a', term: 'x' })).error).toMatch(/Something went wrong/);
});

test('an unexpected preflight answer is reported as a failed check', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  authenticatedFetch.mockReturnValueOnce(reply(200, { surprise: true }));
  const out = await startSummary({ mode: 'title', term: 'x', videoIds: ['a', 'b'], minutes: 10 });
  expect(out.error).toMatch(/Could not check/);
  expect(authenticatedFetch).toHaveBeenCalledTimes(1);
});

test('a reel starts a 5-minute single-source job tagged as reels', async () => {
  authenticatedFetch.mockReturnValue(reply(200, { job_id: 'r1' }));
  expect(await startReel({ videoId: 'a', term: ' topic ' })).toEqual({ jobId: 'r1' });
  expect(bodyOf(authenticatedFetch.mock.calls[0])).toMatchObject({
    video_ids: ['a'], target_duration_minutes: 5, origin: 'reels', source_scope: 'single', discovery_query: 'topic',
  });
});

test('a failed preflight stops the job and shows the backend message', async () => {
  authenticatedFetch.mockReturnValueOnce(reply(429, { detail: 'Too many active jobs.' }));
  const out = await startSummary({ mode: 'title', term: 'x', videoIds: ['a', 'b'], minutes: 10 });
  expect(out.error).toBeTruthy();
  expect(authenticatedFetch).toHaveBeenCalledTimes(1);
});

test('a hung request is aborted instead of locking the chat', async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  authenticatedFetch.mockImplementation((url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const pending = startSummary({ mode: 'title', term: 'x', videoIds: ['a'], minutes: 10 });
  jest.advanceTimersByTime(31000);
  expect((await pending).error).toMatch(/took too long/);
  jest.useRealTimers();
});

test('a hung search gives up with a message', async () => {
  jest.useFakeTimers();
  fetchVideos.mockReturnValue(new Promise(() => {}));
  const caught = searchVideos('x').catch((e) => e.message);
  jest.advanceTimersByTime(31000);
  expect(await caught).toMatch(/took too long/);
  jest.useRealTimers();
});

test('duplicate search results are listed once', async () => {
  const item = (id) => ({ id: { videoId: id }, snippet: { title: id }, duration_seconds: 600 });
  fetchVideos.mockResolvedValue([item('a'), item('a'), item('b')]);
  expect((await searchVideos('x')).map((v) => v.id)).toEqual(['a', 'b']);
});

test('asking a video posts the question and history to that job only', async () => {
  authenticatedFetch.mockReturnValue(reply(200, { answer: 'An answer.', found: true, citations: [{ timestamp_seconds: 3 }] }));
  const out = await askVideo({ jobId: 'job/1', question: 'what is x?', history: [{ question: 'q', cited_seconds: [1] }] });
  expect(out).toEqual({ answer: 'An answer.', found: true, citations: [{ timestamp_seconds: 3 }] });
  expect(authenticatedFetch.mock.calls[0][0]).toBe('http://api/api/v1/chat/job%2F1/ask');
  expect(bodyOf(authenticatedFetch.mock.calls[0])).toEqual({ question: 'what is x?', history: [{ question: 'q', cited_seconds: [1] }] });
});

test('a refused question comes back as a message', async () => {
  authenticatedFetch.mockReturnValue(reply(404, { detail: 'Job not found' }));
  expect((await askVideo({ jobId: 'j', question: 'what?', history: [] })).error).toBeTruthy();
});
