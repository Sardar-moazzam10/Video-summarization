import { fetchTranscript } from './api.js';
import { authenticatedFetch } from './config/api.js';

jest.mock('./config/api.js', () => ({ API_BASE_URL: '', authenticatedFetch: jest.fn() }));

const respond = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

beforeEach(() => authenticatedFetch.mockReset());

test('a video with no transcript gives an empty list', async () => {
  authenticatedFetch.mockImplementation(() => respond(404, { detail: 'Transcript not available for this video' }));
  await expect(fetchTranscript('abc')).resolves.toEqual([]);
});

test('a server failure is an error, not "no transcript"', async () => {
  authenticatedFetch.mockImplementation(() => respond(500, { detail: 'Internal Server Error' }));
  await expect(fetchTranscript('abc')).rejects.toThrow('The transcript could not be loaded. Please try again.');
});

test('a refusal the server explains is shown in its words', async () => {
  authenticatedFetch.mockImplementation(() => respond(429, { detail: 'Too many requests. Try again in a minute.' }));
  await expect(fetchTranscript('abc')).rejects.toThrow('Too many requests. Try again in a minute.');
});

test('a network failure is an error, not "no transcript"', async () => {
  authenticatedFetch.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
  await expect(fetchTranscript('abc')).rejects.toThrow();
});

test('the transcript lines are returned', async () => {
  authenticatedFetch.mockImplementation(() => respond(200, { transcript: [{ text: 'hi', start: 0 }] }));
  await expect(fetchTranscript('abc')).resolves.toEqual([{ text: 'hi', start: 0 }]);
});

// The route answers 503 when YouTube won't serve captions right now; that
// message is written for users, unlike a crash's 500.
test('a "YouTube didn\'t answer" 503 is shown in the server\'s words', async () => {
  authenticatedFetch.mockImplementation(() => respond(503, { detail: "YouTube didn't answer for this video right now. Try again in a minute." }));
  await expect(fetchTranscript('abc')).rejects.toThrow("YouTube didn't answer for this video right now. Try again in a minute.");
});
