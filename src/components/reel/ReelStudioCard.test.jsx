import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ReelStudioCard from './ReelStudioCard.jsx';

const mockCandidates = [
  {
    id: 'moment_0',
    index: 0,
    title: 'Top Highlight Moment',
    start_time: 67,
    duration_seconds: 30,
    video_id: 'abcdefghijk',
    license_label: '⚖️ CC BY (Safe to Publish)',
    is_cc_by: true,
  },
  {
    id: 'moment_1',
    index: 1,
    title: 'Adding Contact Info',
    start_time: 0,
    duration_seconds: 45,
    video_id: 'abcdefghijk',
    timeline: 'highlight',
    license_label: '🔒 Standard License (Fair-Use Transformative)',
    is_cc_by: false,
  },
];

describe('ReelStudioCard Component', () => {
  beforeEach(() => {
    sessionStorage.clear();
    global.fetch = jest.fn((url) => {
      if (url.includes('/candidates')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ candidates: mockCandidates }),
        });
      }
      return Promise.reject(new Error('Unknown url'));
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('renders candidate moments successfully', async () => {
    render(<ReelStudioCard mergeId="test-job-123" />);

    expect(await screen.findByRole('radio', { name: /Top Highlight Moment/ })).toBeInTheDocument();
    expect(screen.getAllByRole('radio', { name: /Highlight|Contact/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Create short' })).toBeInTheDocument();
  });

  test('offers no narrator: the sound is always the original audio', async () => {
    render(<ReelStudioCard mergeId="test-job-123" />);
    await screen.findByRole('radio', { name: /Top Highlight Moment/ });

    expect(screen.queryByText(/narrator|voiceover/i)).toBeNull();
    expect(screen.getByText('Original audio')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create short' }));
    await waitFor(() => expect(global.fetch.mock.calls.some(([url]) => url.includes('/render'))).toBe(true));
    const [, options] = global.fetch.mock.calls.find(([url]) => url.includes('/render'));
    // No captions are offered for a moment that has none, so none are asked for.
    expect(JSON.parse(options.body)).toEqual({ candidate_idx: 0, candidate_id: 'moment_0', framing: 'fill', focus: 50, captions: false });
  });

  test('the look is chosen before creating, and the short is made in the background', async () => {
    const withCaptions = [{ ...mockCandidates[0], has_captions: true, text: 'CI stands for continuous integration' }];
    const ready = {
      job_id: 'test-job-123', reel_id: 'moment_0_original_cc', status: 'ready', framing: 'fit', focus: 50, captions: true,
      candidate: { id: 'moment_0', title: 'Top Highlight Moment' }, video_url: '/x', media_token: 't', duration_seconds: 30,
    };
    let checks = 0;
    global.fetch = jest.fn((url, options) => {
      const answer = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
      if (url.includes('/candidates')) return answer({ candidates: withCaptions });
      if (url.includes('/render/')) { checks += 1; return answer(ready); }
      if (url.endsWith('/render') && options?.method === 'POST') return answer({ ...ready, status: 'rendering', stage: 'fetching', video_url: undefined });
      return Promise.reject(new Error('Unknown url'));
    });

    render(<ReelStudioCard mergeId="test-job-123" />);
    await screen.findByRole('radio', { name: /Top Highlight Moment/ });
    expect(screen.getByRole('switch', { name: 'Captions' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('slider')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Whole picture' }));
    expect(screen.queryByRole('slider')).toBeNull();           // nothing to shift when the whole picture shows

    fireEvent.click(screen.getByRole('button', { name: 'Create short' }));
    await waitFor(() => expect(checks).toBeGreaterThan(0));
    const [, sent] = global.fetch.mock.calls.find(([url]) => url.endsWith('/render'));
    expect(JSON.parse(sent.body)).toMatchObject({ framing: 'fit', focus: 50, captions: true });
    expect(await screen.findByRole('button', { name: 'Open the finished short' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create short' })).toBeNull();

    // Another look of the same moment is a different short, so it can be created.
    fireEvent.click(screen.getByRole('switch', { name: 'Captions' }));
    expect(screen.getByRole('button', { name: 'Create short' })).toBeEnabled();
  });

  test('a moment can be watched on YouTube from its start to its end', async () => {
    render(<ReelStudioCard mergeId="test-job-123" />);
    await screen.findByRole('radio', { name: /Top Highlight Moment/ });

    fireEvent.click(screen.getByRole('button', { name: /Watch moment 1/ }));
    expect(screen.getByTitle(/Moment 1/)).toHaveAttribute(
      'src', 'https://www.youtube.com/embed/abcdefghijk?start=67&end=97&autoplay=1&rel=0&playsinline=1'
    );
    // A moment placed on the merged highlight video has no time in a YouTube video.
    expect(screen.queryByRole('button', { name: /Watch moment 2/ })).toBeNull();
  });
});
