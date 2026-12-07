import { buildKeywordMergeRequest } from './SearchByKeywordsPage';

test.each([
  [['a'], 'single'],
  [['a', 'b'], 'multi'],
])('keyword request declares semantic intent for %s source mode', (videoIds, sourceScope) => {
  const request = buildKeywordMergeRequest(videoIds, 5, ' machine learning ');
  expect(request.summary_scope).toBe('keyword');
  expect(request.source_scope).toBe(sourceScope);
  expect(request.summary_query).toBe('machine learning');
  expect(request.selected_keywords).toEqual(['machine learning']);
  expect(request.discovery_query).toBeUndefined();
  expect(request.query).toBeUndefined();
});

test('comma-separated keywords are all kept, trimmed and de-duplicated', () => {
  const request = buildKeywordMergeRequest(['a'], 5, 'inflation, interest rates , inflation');
  expect(request.selected_keywords).toEqual(['inflation', 'interest rates']);
});

describe('fetchVideoSummary', () => {
  const api = require('./config/api.js');
  const { fetchVideoSummary } = require('./SearchByKeywordsPage');
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  let spy;
  afterEach(() => spy.mockRestore());

  // Reproduced in QA: a failed request returned the text "Summary generation
  // failed.", which was stored as the summary, so the video could never be retried.
  test('a server failure throws instead of returning text that looks like a summary', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(500, { detail: 'Traceback…' }));
    await expect(fetchVideoSummary('words')).rejects.toThrow('The summary could not be created. Please try again.');
  });

  test('a 4xx explains itself with the server message', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(429, { detail: 'Too many requests. Wait a minute.' }));
    await expect(fetchVideoSummary('words')).rejects.toThrow('Too many requests. Wait a minute.');
  });

  test('a network failure says the server could not be reached', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchVideoSummary('words')).rejects.toThrow(/could not reach the server/i);
  });

  test('an aborted request resolves to null', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockRejectedValue(Object.assign(new Error('x'), { name: 'AbortError' }));
    await expect(fetchVideoSummary('words')).resolves.toBeNull();
  });

  test('a summary is returned as is', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(200, { summary: 'It is about creativity.' }));
    await expect(fetchVideoSummary('words')).resolves.toBe('It is about creativity.');
  });

  // Auto-captions often have no punctuation; with the id the server rebuilds
  // sentences from the stored caption timing.
  test('the video id is sent with the text', async () => {
    spy = jest.spyOn(api, 'authenticatedFetch').mockResolvedValue(reply(200, { summary: 'S.' }));
    await fetchVideoSummary('words', undefined, 'abc123def45');
    expect(JSON.parse(spy.mock.calls[0][1].body)).toEqual({ text: 'words', videoId: 'abc123def45' });
  });
});
