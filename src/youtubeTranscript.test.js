import { fetchTranscript } from './youtubeTranscript.mjs';
import { authenticatedFetch } from './config/api.js';

jest.mock('./config/api.js', () => ({ API_BASE_URL: '', authenticatedFetch: jest.fn() }));

const respond = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

beforeEach(() => authenticatedFetch.mockReset());

test('no English captions (404) is an empty transcript', async () => {
  authenticatedFetch.mockImplementation(() => respond(404, { detail: 'Transcript not available for this video' }));
  await expect(fetchTranscript('v')).resolves.toEqual([]);
});

test('YouTube not answering (503) is an error with its status, not "no captions"', async () => {
  authenticatedFetch.mockImplementation(() => respond(503, { detail: "YouTube didn't answer for this video right now. Try again in a minute." }));
  await expect(fetchTranscript('v')).rejects.toMatchObject({ status: 503, message: expect.stringContaining('YouTube') });
});

test('a server error is an error with its status', async () => {
  authenticatedFetch.mockImplementation(() => respond(500, {}));
  await expect(fetchTranscript('v')).rejects.toMatchObject({ status: 500 });
});
