/**
 * Reproduced live: the scorecard was ready on the server, but the page said
 * "Measuring summary & video quality…" forever. QualityPanel re-polled only when
 * `evaluation_state` CHANGED, and it stays "running" between polls, so it polled once.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';

jest.mock('framer-motion', () => {
  const React = require('react');
  const passthrough = (tag) =>
    React.forwardRef(({ children, initial, animate, exit, transition, whileHover, whileTap, ...rest }, ref) =>
      React.createElement(tag, { ...rest, ref }, children)
    );
  return { motion: new Proxy({}, { get: (_, tag) => passthrough(tag) }), AnimatePresence: ({ children }) => children };
});
jest.mock('./config/api.js', () => ({
  API_BASE_URL: 'http://localhost:8000',
  authenticatedFetch: jest.fn(),
}));

import { authenticatedFetch } from './config/api.js';
import QualityPanel from './QualityPanel.js';

// A fresh object per response, exactly like parsing JSON off the network (a shared object would
// make React bail out of the state update and hide the bug).
const respond = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ...body }) });
const running = { evaluation_state: 'running', summary_score: null, video_score: null, check_a: {}, check_b: {} };
const done = {
  evaluation_state: 'completed', summary_score: 64, video_score: 93.8,
  check_a: { verdict: 'FAIR — captures the gist' }, check_b: { verdict: 'GOOD — matches' },
};

beforeEach(() => { jest.useFakeTimers(); authenticatedFetch.mockReset(); });
afterEach(() => { jest.useRealTimers(); });

test('keeps polling while the scorecard is still running and shows the scores when ready', async () => {
  authenticatedFetch
    .mockImplementationOnce(() => respond(running))
    .mockImplementationOnce(() => respond(running))
    .mockImplementationOnce(() => respond(running))
    .mockImplementation(() => respond(done));
  const onData = jest.fn();

  render(<QualityPanel mergeId="job-1" onData={onData} />);
  await act(async () => {});
  expect(screen.getByText(/Measuring summary & video quality/)).toBeInTheDocument();

  // Each poll: fire the 3s timer, then let the mocked fetch -> json -> setState chain settle.
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { jest.advanceTimersByTime(3100); });
    await act(async () => { for (let k = 0; k < 6; k += 1) await Promise.resolve(); });
  }

  expect(screen.getByText('AI Summary')).toBeInTheDocument();
  expect(authenticatedFetch.mock.calls.length).toBeGreaterThanOrEqual(4);
  expect(onData).toHaveBeenLastCalledWith(expect.objectContaining({ summary_score: 64, video_score: 93.8 }));
});

test('a summary without a highlight video shows no empty video score and no developer text', async () => {
  // check_b as stored for summaries made before the backend returned a code.
  authenticatedFetch.mockImplementation(() => respond({
    evaluation_state: 'completed', summary_score: 76, video_score: null,
    check_a: { verdict: 'GOOD — summary faithfully captures the video' },
    check_b: { verdict: 'No clips provided — pass --clips-file to evaluate the video' },
  }));

  render(<QualityPanel mergeId="job-1" />);
  await act(async () => { for (let k = 0; k < 6; k += 1) await Promise.resolve(); });

  expect(screen.getByText('AI Summary')).toBeInTheDocument();
  expect(screen.queryByText('Clip Evidence')).toBeNull();
  expect(screen.queryByText(/clips-file/)).toBeNull();
});

test.each([
  ['timed out', 'unavailable', 'Quality evaluation exceeded the 120 second limit.'],
  ['crashed', 'failed', 'Quality evaluation failed: KeyError'],
])('a check that %s says so in plain words, even with an old saved reason', async (_label, state, reason) => {
  authenticatedFetch.mockImplementation(() => respond({
    unavailable: true, reason, evaluation_state: state, summary_score: null, video_score: null, check_a: {}, check_b: {},
  }));

  render(<QualityPanel mergeId="job-1" />);
  await act(async () => { for (let k = 0; k < 6; k += 1) await Promise.resolve(); });

  expect(screen.getByText(/couldn't check the quality of this summary/)).toBeInTheDocument();
  expect(screen.queryByText(/second limit|KeyError/)).toBeNull();
});
