import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ActiveJobPill from './ActiveJobPill.jsx';
import { clearActiveJob, getActiveJob, setActiveJob } from '../utils/activeJob.js';
import { clearSession } from '../utils/session.js';
import { authenticatedFetch } from '../config/api.js';

jest.mock('../config/api.js', () => ({ API_BASE_URL: '', authenticatedFetch: jest.fn() }));

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const renderAt = (path) => render(<MemoryRouter initialEntries={[path]}><ActiveJobPill /></MemoryRouter>);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('user', JSON.stringify({ username: 'sam' }));
  authenticatedFetch.mockReset();
});

describe('activeJob storage', () => {
  test('is remembered per account and cleared on sign-out', () => {
    setActiveJob('job-1');
    expect(getActiveJob()).toEqual({ id: 'job-1', username: 'sam' });

    localStorage.setItem('user', JSON.stringify({ username: 'someone-else' }));
    expect(getActiveJob()).toBeNull();

    clearSession();
    expect(localStorage.getItem('vf-active-job')).toBeNull();
  });

  test('clearing with another job id leaves the remembered job alone', () => {
    setActiveJob('job-1');
    clearActiveJob('job-2');
    expect(getActiveJob()?.id).toBe('job-1');
    clearActiveJob('job-1');
    expect(getActiveJob()).toBeNull();
  });
});

describe('ActiveJobPill', () => {
  test('shows nothing without a running summary, or on that summary’s own page', () => {
    const { container, unmount } = renderAt('/history');
    expect(container).toBeEmptyDOMElement();
    unmount();

    setActiveJob('job-1');
    expect(renderAt('/merged-player/job-1').container).toBeEmptyDOMElement();
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  test('on another page it links back to the running summary with its progress', async () => {
    setActiveJob('job-1');
    authenticatedFetch.mockImplementation(() => json({ status: 'summarizing', progress_percent: 86 }));
    renderAt('/history');
    expect(await screen.findByText('86% · Open')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/merged-player/job-1');
  });

  test('a summary that finishes elsewhere is saved to the Library and can be dismissed', async () => {
    setActiveJob('job-1');
    authenticatedFetch.mockImplementation((url, options) => {
      if (options?.method === 'POST') return json({});
      if (url.endsWith('/result')) return json({ video_ids: ['v1'], source_titles: { v1: 'A talk' } });
      return json({ status: 'completed', progress_percent: 100 });
    });
    renderAt('/history');
    expect(await screen.findByText('Your summary is ready')).toBeInTheDocument();

    const post = authenticatedFetch.mock.calls.find(([, options]) => options?.method === 'POST');
    expect(JSON.parse(post[1].body)).toMatchObject({ type: 'merge', jobId: 'job-1', title: 'A talk', username: 'sam' });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(getActiveJob()).toBeNull();
  });

  test('after a page switch or reload it shows the last progress seen, never a made-up 0%', () => {
    setActiveJob('job-1', { state: 'running', percent: 40 });
    authenticatedFetch.mockImplementation(() => new Promise(() => {})); // server not answered yet
    renderAt('/history');
    expect(screen.getByText('40% · Open')).toBeInTheDocument();
    expect(screen.queryByText(/^0%/)).toBeNull();
  });

  test('with no progress seen yet it says it is checking, not 0%', () => {
    setActiveJob('job-1');
    authenticatedFetch.mockImplementation(() => new Promise(() => {}));
    renderAt('/history');
    expect(screen.getByText('Checking… · Open')).toBeInTheDocument();
  });

  test('a summary that finished stays finished after a reload, without asking the server again', () => {
    setActiveJob('job-1', { state: 'done', percent: 100 });
    renderAt('/history');
    expect(screen.getByText('Your summary is ready')).toBeInTheDocument();
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  test('progress the summary page saw carries over to the pill', async () => {
    setActiveJob('job-1');
    setActiveJob('job-1', { state: 'running', percent: 62 });
    setActiveJob('job-1', { state: 'running', percent: 30 }); // an older answer never moves it back
    expect(getActiveJob()).toMatchObject({ state: 'running', percent: 62 });
    authenticatedFetch.mockImplementation(() => json({ status: 'summarizing', progress_percent: 70 }));
    renderAt('/history');
    expect(screen.getByText('62% · Open')).toBeInTheDocument();
    expect(await screen.findByText('70% · Open')).toBeInTheDocument();
    expect(getActiveJob()).toMatchObject({ percent: 70 });
  });

  test('a job the server no longer knows is forgotten', async () => {
    setActiveJob('job-1');
    authenticatedFetch.mockImplementation(() => json({}, 404));
    renderAt('/history');
    await waitFor(() => expect(getActiveJob()).toBeNull());
    await act(async () => {});
    expect(screen.queryByRole('status')).toBeNull();
  });
});
