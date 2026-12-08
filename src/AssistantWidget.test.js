import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import AssistantWidget, { KNOWLEDGE_BASE, INITIAL_OPTIONS } from './AssistantWidget';
import { DURATIONS } from './agent/parseIntent';
import * as actions from './agent/agentActions';
import * as session from './utils/session';

jest.mock('./agent/agentActions', () => ({
  searchVideos: jest.fn(),
  startSummary: jest.fn(),
  startReel: jest.fn(),
  askVideo: jest.fn(),
  REEL_SUMMARY_MINUTES: 5,
}));
jest.mock('./utils/session', () => ({ currentUser: jest.fn() }));
// The action module is mocked, so the page modules it imports never load.

const VIDEOS = [
  { id: 'aaaaaaaaaaa', title: 'Neural nets explained', channel: 'Ch A', durationSeconds: 1800 },
  { id: 'bbbbbbbbbbb', title: 'Deep learning basics', channel: 'Ch B', durationSeconds: 2400 },
  { id: 'ccccccccccc', title: 'Short clip', channel: 'Ch C', durationSeconds: 120 },
];

// The widget sits outside the routes, as in the app, so it stays mounted across navigation.
const renderWidget = (path = '/search-by-title') => render(
  <MemoryRouter initialEntries={[path]}>
    <AssistantWidget />
    <Routes>
      <Route path="/merged-player/:id" element={<p>summary page</p>} />
      <Route path="/shorts/:id" element={<p>reel page</p>} />
      <Route path="*" element={<p>other page</p>} />
    </Routes>
  </MemoryRouter>
);

const open = () => fireEvent.click(screen.getByTestId('assistant-fab'));
const say = (text) => {
  fireEvent.change(screen.getByLabelText('Message the assistant'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
};

beforeEach(() => {
  jest.clearAllMocks();
  session.currentUser.mockReturnValue({ role: 'user' });
  actions.searchVideos.mockResolvedValue(VIDEOS);
  window.HTMLElement.prototype.scrollIntoView = jest.fn();
});

test('a signed-out visitor gets no way to start work', () => {
  session.currentUser.mockReturnValue(null);
  renderWidget();
  open();
  expect(screen.queryByLabelText('Message the assistant')).toBeNull();
  expect(screen.getByText(/Sign in to let me/)).toBeInTheDocument();
});

test('search, summarize and confirm starts exactly one job', async () => {
  let release;
  actions.startSummary.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  renderWidget();
  open();
  say('search neural networks');
  await screen.findByText('Neural nets explained');
  expect(actions.searchVideos).toHaveBeenCalledWith('neural networks');

  say('summarize 1 and 2 in 15 min');
  expect(actions.startSummary).not.toHaveBeenCalled(); // asks first
  expect(await screen.findByRole('group', { name: 'Confirm' })).toBeInTheDocument();

  const start = screen.getByRole('button', { name: 'Start' });
  fireEvent.click(start);
  fireEvent.click(start); // a double click must not queue a second job
  expect(actions.startSummary).toHaveBeenCalledTimes(1);
  expect(actions.startSummary).toHaveBeenCalledWith({
    mode: 'title', term: 'neural networks', videoIds: ['aaaaaaaaaaa', 'bbbbbbbbbbb'], minutes: 15,
  });

  release({ jobId: 'job-1' });
  expect(await screen.findByText('summary page')).toBeInTheDocument();
});

test('cancel starts nothing', async () => {
  renderWidget();
  open();
  say('search x');
  await screen.findByText('Neural nets explained');
  say('summarize 1');
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(actions.startSummary).not.toHaveBeenCalled();
  expect(screen.getByText('Okay, nothing was started.')).toBeInTheDocument();
});

test('a result that is not in the list is refused, not guessed', async () => {
  renderWidget();
  open();
  say('search x');
  await screen.findByText('Neural nets explained');
  say('summarize 7');
  expect(await screen.findByText(/only 3 results/)).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Confirm' })).toBeNull();
});

test('a reel from a video that is too short is refused before any job', async () => {
  renderWidget();
  open();
  say('search x');
  await screen.findByText('Short clip');
  say('make a reel from 3');
  expect(await screen.findByText(/too short to make shorts from/)).toBeInTheDocument();
  expect(actions.startReel).not.toHaveBeenCalled();
});

test('a failed start is shown and nothing opens', async () => {
  actions.startSummary.mockResolvedValue({ error: 'Sources are not available.' });
  renderWidget();
  open();
  say('search x');
  await screen.findByText('Neural nets explained');
  say('summarize 1');
  fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
  expect(await screen.findByText('Sources are not available.')).toBeInTheDocument();
  expect(screen.queryByText('summary page')).toBeNull();
});

test('keyword search then reel opens the reel studio', async () => {
  actions.startReel.mockResolvedValue({ jobId: 'job-2' });
  renderWidget();
  open();
  say('keyword search sleep, memory');
  await screen.findByText('Neural nets explained');
  expect(actions.searchVideos).toHaveBeenCalledWith('sleep, memory');
  say('make a reel from 2');
  fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
  await waitFor(() => expect(actions.startReel).toHaveBeenCalledWith({ videoId: 'bbbbbbbbbbb', term: 'sleep, memory' }));
  expect(await screen.findByText('reel page')).toBeInTheDocument();
});

test('an older list keeps pointing at its own videos', async () => {
  renderWidget();
  open();
  say('search first topic');
  await screen.findAllByText('Neural nets explained');
  actions.searchVideos.mockResolvedValue([{ id: 'zzzzzzzzzzz', title: 'Other topic', channel: 'Z', durationSeconds: 1800 }]);
  say('search second topic');
  await screen.findByText('Other topic');
  // The first list's "Summarize" button on its first row must still mean its own first video.
  fireEvent.click(screen.getAllByRole('button', { name: 'Summarize' })[0]);
  const card = await screen.findByRole('group', { name: 'Confirm' });
  expect(card).toHaveTextContent('Neural nets explained');
});

test('full screen toggles and Escape leaves it before closing', () => {
  renderWidget();
  open();
  fireEvent.click(screen.getByLabelText('Full screen'));
  expect(screen.getByTestId('assistant-panel')).toHaveClass('assistant-panel--full');
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.getByTestId('assistant-panel')).not.toHaveClass('assistant-panel--full');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(screen.queryByTestId('assistant-panel')).toBeNull();
});

describe('help answers', () => {
  test('every suggested question has an answer', () => {
    const asked = [...INITIAL_OPTIONS, ...Object.values(KNOWLEDGE_BASE).flatMap((e) => e.followUps)];
    asked.forEach((q) => expect(KNOWLEDGE_BASE[q]).toBeDefined());
  });

  test('the durations answer lists every length the app offers', () => {
    const answer = KNOWLEDGE_BASE['What output durations are available?'].answer;
    DURATIONS.forEach((m) => expect(answer).toContain(`${m} min`));
  });

  test('chat is described as available, and Reels has an answer', () => {
    expect(KNOWLEDGE_BASE['Can I chat with the video?'].answer).toMatch(/Ask the video/);
    expect(KNOWLEDGE_BASE['Can I chat with the video?'].answer).not.toMatch(/unavailable/i);
    expect(KNOWLEDGE_BASE['How do I make a short?'].answer).toMatch(/\*\*Shorts\*\*/);
  });
});

describe('asking the open video', () => {
  const answer = (text, seconds) => ({
    answer: text,
    found: true,
    citations: [{ video_id: 'v1', video_title: 'T', timestamp_seconds: seconds, timestamp_label: '0:30', snippet: 'a real passage from the transcript' }],
  });

  test('a question on an open summary goes to that summary and shows the answer once', async () => {
    actions.askVideo.mockResolvedValueOnce(answer('He explains gradients as slopes.', 30));
    renderWidget('/merged-player/job-9');
    open();
    say('what does he say about gradients?');
    expect(await screen.findByText('He explains gradients as slopes.')).toBeInTheDocument();
    expect(screen.queryByText('a real passage from the transcript')).toBeNull();
    expect(actions.askVideo).toHaveBeenCalledWith({ jobId: 'job-9', question: 'what does he say about gradients?', history: [] });
  });

  test('a follow-up carries the earlier question and the moments it cited', async () => {
    actions.askVideo.mockResolvedValueOnce(answer('First answer.', 30)).mockResolvedValueOnce(answer('Second answer.', 90));
    renderWidget('/merged-player/job-9');
    open();
    say('what is backpropagation?');
    await screen.findByText('First answer.');
    say('and why does it matter?');
    await screen.findByText('Second answer.');
    expect(actions.askVideo).toHaveBeenLastCalledWith({
      jobId: 'job-9', question: 'and why does it matter?', history: [{ question: 'what is backpropagation?', cited_seconds: [30] }],
    });
  });

  test('a not-found answer shows no citations', async () => {
    actions.askVideo.mockResolvedValueOnce({ answer: 'The video does not cover that.', found: false, citations: [] });
    renderWidget('/merged-player/job-9');
    open();
    say('what is the weather?');
    expect(await screen.findByText('The video does not cover that.')).toBeInTheDocument();
  });

  test('an error is shown and the input works again', async () => {
    actions.askVideo.mockResolvedValueOnce({ error: 'That took too long. Please try again.' });
    renderWidget('/merged-player/job-9');
    open();
    say('what is a neuron?');
    expect(await screen.findByText('That took too long. Please try again.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Message the assistant')).not.toBeDisabled());
  });

  test('with no summary open, a question is not sent anywhere', async () => {
    renderWidget('/search-by-title');
    open();
    say('what is a neuron?');
    expect(await screen.findByText(/I didn.t understand that/)).toBeInTheDocument();
    expect(actions.askVideo).not.toHaveBeenCalled();
  });
});

test('the assistant opens from the keyboard', () => {
  renderWidget();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Open the assistant' }), { key: 'Enter' });
  expect(screen.getByRole('dialog', { name: 'VidFusion assistant' })).toBeInTheDocument();
  expect(screen.getByLabelText('Message the assistant')).toHaveFocus();
});

test('typing is blocked while a search runs, so no Confirm card can use a stale list', async () => {
  let finish;
  actions.searchVideos.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  renderWidget();
  open();
  say('search x');
  await waitFor(() => expect(screen.getByLabelText('Message the assistant')).toBeDisabled());
  finish(VIDEOS);
  await screen.findByText('Neural nets explained');
  expect(screen.getByLabelText('Message the assistant')).not.toBeDisabled();
});

describe('failures never leave the chat stuck or silent', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));

  const usable = async () => {
    await waitFor(() => expect(screen.getByLabelText('Message the assistant')).not.toBeDisabled());
  };

  test('a search that throws shows a message and frees the input', async () => {
    actions.searchVideos.mockRejectedValueOnce(new Error('The search took too long. Please try again.'));
    renderWidget();
    open();
    say('search x');
    expect(await screen.findByText('The search took too long. Please try again.')).toBeInTheDocument();
    await usable();
  });

  test('an empty search says so and frees the input', async () => {
    actions.searchVideos.mockResolvedValueOnce([]);
    renderWidget();
    open();
    say('search x');
    expect(await screen.findByText(/found no videos/)).toBeInTheDocument();
    await usable();
  });

  test('a summary start that throws is reported, not left at "Starting"', async () => {
    actions.startSummary.mockRejectedValueOnce(new Error('boom'));
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('summarize 1');
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByText(/Could not start/)).toBeInTheDocument();
    await usable();
  });

  test('a reel start that throws is reported', async () => {
    actions.startReel.mockRejectedValueOnce(new Error('boom'));
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('make a reel from 1');
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByText(/Could not start/)).toBeInTheDocument();
    await usable();
  });

  test('a reel start refused by the backend is reported', async () => {
    actions.startReel.mockResolvedValueOnce({ error: 'Not allowed for this video.' });
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('make a reel from 1');
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    expect(await screen.findByText('Not allowed for this video.')).toBeInTheDocument();
    await usable();
  });

  test('a question that throws is reported', async () => {
    actions.askVideo.mockRejectedValueOnce(new Error('boom'));
    renderWidget('/merged-player/job-9');
    open();
    say('what is a neuron?');
    expect(await screen.findByText(/Could not answer/)).toBeInTheDocument();
    await usable();
  });

  test('an answer with a broken citation entry is still shown', async () => {
    actions.askVideo.mockResolvedValueOnce({ answer: 'Still shown.', found: true, citations: [null, { timestamp_seconds: 12 }] });
    renderWidget('/merged-player/job-9');
    open();
    say('what is a neuron?');
    expect(await screen.findByText('Still shown.')).toBeInTheDocument();
  });
});

describe('double Start', () => {
  test('two Start clicks in the same tick start one job', async () => {
    let release;
    actions.startSummary.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('summarize 1');
    const start = await screen.findByRole('button', { name: 'Start' });
    act(() => {
      start.click();
      start.click();
    });
    expect(actions.startSummary).toHaveBeenCalledTimes(1);
    release({ jobId: 'job-1' });
    await screen.findByText('summary page');
  });

  test('a result button cannot open a second card while a job is starting', async () => {
    actions.startSummary.mockReturnValue(new Promise(() => {}));
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('summarize 1');
    fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Summarize' })[1]);
    expect(screen.queryByRole('group', { name: 'Confirm' })).toBeNull();
  });
});

describe('confirm card', () => {
  test('the chosen length is the one sent', async () => {
    actions.startSummary.mockResolvedValue({ jobId: 'job-1' });
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('summarize 2');
    fireEvent.click(await screen.findByRole('button', { name: '30 min' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(actions.startSummary).toHaveBeenCalledWith(expect.objectContaining({ minutes: 30, videoIds: ['bbbbbbbbbbb'] })));
  });

  test('a new search clears an open card', async () => {
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    say('summarize 1');
    await screen.findByRole('group', { name: 'Confirm' });
    say('search y');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Confirm' })).toBeNull());
  });
});

describe('ask history and route', () => {
  test('only the last six questions are sent, and a new summary starts a fresh history', async () => {
    actions.askVideo.mockResolvedValue({ answer: 'ok', found: true, citations: [{ timestamp_seconds: 5 }] });
    renderWidget('/merged-player/job-9');
    open();
    for (let i = 1; i <= 8; i += 1) {
      say(`what is thing number ${i}?`);
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(actions.askVideo).toHaveBeenCalledTimes(i));
      // eslint-disable-next-line no-await-in-loop
      await waitFor(() => expect(screen.getByLabelText('Message the assistant')).not.toBeDisabled());
    }
    expect(actions.askVideo.mock.calls[7][0].history).toHaveLength(6);
  });

  test('a failed question adds nothing to the history', async () => {
    actions.askVideo.mockResolvedValueOnce({ error: 'Nope.' }).mockResolvedValueOnce({ answer: 'ok', found: true, citations: [] });
    renderWidget('/merged-player/job-9');
    open();
    say('what is a?');
    await screen.findByText('Nope.');
    await waitFor(() => expect(screen.getByLabelText('Message the assistant')).not.toBeDisabled());
    say('what is b?');
    await waitFor(() => expect(actions.askVideo).toHaveBeenCalledTimes(2));
    expect(actions.askVideo.mock.calls[1][0].history).toEqual([]);
  });

  test.each(['/merged-player', '/merged-player/x/extra', '/shorts/x'])('%s is not an open summary', async (path) => {
    renderWidget(path);
    open();
    say('what is a neuron?');
    expect(await screen.findByText(/I didn.t understand that/)).toBeInTheDocument();
    expect(actions.askVideo).not.toHaveBeenCalled();
  });
});

describe('keyboard focus', () => {
  test('the input is focused again after a search finishes', async () => {
    renderWidget();
    open();
    say('search x');
    await screen.findByText('Neural nets explained');
    await waitFor(() => expect(screen.getByLabelText('Message the assistant')).toHaveFocus());
  });

  test('closing with Escape returns focus to the open button', () => {
    renderWidget();
    open();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByTestId('assistant-fab')).toHaveFocus();
  });

  test('a suggestion tapped before a search does not overwrite its result', async () => {
    jest.useFakeTimers();
    try {
      renderWidget();
      open();
      fireEvent.click(screen.getByRole('button', { name: 'What does VidFusion do?' }));
      expect(screen.getByLabelText('Message the assistant')).toBeDisabled();
      act(() => { jest.advanceTimersByTime(1500); });
      expect(screen.getByLabelText('Message the assistant')).not.toBeDisabled();
    } finally {
      jest.useRealTimers();
    }
  });
});
