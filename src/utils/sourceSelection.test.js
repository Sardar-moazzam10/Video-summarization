import { act, render, screen } from '@testing-library/react';
import {
  DEFAULT_SOURCE_LIMIT, capSources, getSourceLimit, loadSourceLimits, setSourceLimits,
  sourceLimitMessage, toggleSource, useSourceLimit,
} from './sourceSelection.js';

const ids = (n) => Array.from({ length: n }, (_, i) => `v${i}`);

afterEach(() => setSourceLimits({ overall: DEFAULT_SOURCE_LIMIT, keyword: DEFAULT_SOURCE_LIMIT }));

test('defaults to 3 videos for both summary types until the backend answers', () => {
  expect(getSourceLimit('overall')).toBe(3);
  expect(getSourceLimit('keyword')).toBe(3);
});

test('adds a video while under the limit', () => {
  expect(toggleSource(ids(2), 'new', 3)).toEqual({ selection: [...ids(2), 'new'], blocked: false });
});

test('blocks one past the limit and leaves the selection unchanged', () => {
  const full = ids(3);
  const result = toggleSource(full, 'fourth', 3);
  expect(result.blocked).toBe(true);
  expect(result.selection).toBe(full);
});

test('each summary type uses its own limit', () => {
  setSourceLimits({ overall: 4, keyword: 2 });
  expect(toggleSource(ids(3), 'x', getSourceLimit('overall')).blocked).toBe(false);
  expect(toggleSource(ids(2), 'x', getSourceLimit('keyword')).blocked).toBe(true);
});

test('deselecting still works when the selection is full', () => {
  expect(toggleSource(ids(3), 'v1', 3)).toEqual({ selection: ['v0', 'v2'], blocked: false });
});

test('capSources trims an over-limit restored selection and tolerates bad input', () => {
  expect(capSources(ids(8), 3)).toEqual(ids(3));
  expect(capSources(null)).toEqual([]);
});

test('the message names the limit', () => {
  expect(sourceLimitMessage(3)).toMatch(/up to 3 videos/);
});

test('loads the limits from the backend and re-renders, ignoring out-of-range values', async () => {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ overall: 5, keyword: 9 }) });
  const Show = () => <span>{useSourceLimit('overall')}/{useSourceLimit('keyword')}</span>;
  render(<Show />);
  await act(() => loadSourceLimits());
  expect(screen.getByText('5/3')).toBeInTheDocument();
  expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/v1\/merge\/limits$/));
  delete global.fetch;
});
