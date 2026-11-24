import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RecentWork from './RecentWork.jsx';
import { authenticatedFetch } from '../../config/api.js';

jest.mock('../../config/api.js', () => ({ API_BASE_URL: '', authenticatedFetch: jest.fn() }));

const HISTORY = [
  { type: 'merge', jobId: 'job-1', title: 'A talk', videoIds: ['abcdefghijk'], videoCount: 1, timestamp: '2026-11-25T10:00:00' },
  { type: 'search', query: 'deep work', timestamp: '2026-11-25T09:00:00' },
  { type: 'search', query: 'Deep Work', timestamp: '2026-11-25T08:00:00' },
  { type: 'transcript-view', videoId: 'zyxwvutsrqp', timestamp: '2026-11-25T07:00:00' },
];
const answer = (rows) => authenticatedFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve(rows) });
const show = (props) => render(
  <MemoryRouter><RecentWork title="Your recent summaries" types={['merge']} fallback={<p>Start here</p>} {...props} /></MemoryRouter>
);

beforeEach(() => {
  localStorage.setItem('user', JSON.stringify({ username: 'sam' }));
  authenticatedFetch.mockReset();
});

test('shows only this page’s kind of work, linking to it', async () => {
  answer(HISTORY);
  show();
  expect(await screen.findByRole('link', { name: 'Open A talk' })).toHaveAttribute('href', '/merged-player/job-1');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByText('Start here')).toBeNull();
});

test('recent searches can be run again, each listed once', async () => {
  answer(HISTORY);
  const onPickSearch = jest.fn();
  show({ onPickSearch });
  fireEvent.click(await screen.findByRole('button', { name: 'deep work' }));
  expect(onPickSearch).toHaveBeenCalledWith('deep work');
  expect(screen.queryByRole('button', { name: 'Deep Work' })).toBeNull();
});

test('someone with nothing yet, or a failed load, sees the fallback', async () => {
  answer([]);
  const first = show();
  expect(await screen.findByText('Start here')).toBeInTheDocument();
  first.unmount();

  authenticatedFetch.mockRejectedValue(new Error('offline'));
  show();
  expect(await screen.findByText('Start here')).toBeInTheDocument();
});

test('a page with nothing of its own yet shows other recent work under an honest heading', async () => {
  answer(HISTORY); // the one summary carries no origin
  show({ title: 'Your keyword work', origin: 'keyword', looseTitle: 'Your recent summaries' });
  expect(await screen.findByRole('heading', { name: 'Your recent summaries' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Your keyword work' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open A talk' })).toBeInTheDocument();
});

test('once the page has its own work, only that is shown', async () => {
  answer([...HISTORY, { type: 'merge', jobId: 'job-k', title: 'Keyword one', origin: 'keyword', videoIds: ['abcdefghijk'], timestamp: '2026-11-25T11:00:00' }]);
  show({ title: 'Your keyword work', origin: 'keyword', looseTitle: 'Your recent summaries' });
  expect(await screen.findByRole('heading', { name: 'Your keyword work' })).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
});
