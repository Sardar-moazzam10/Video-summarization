import { MAX_SOURCE_VIDEOS, capSources, toggleSource } from './sourceSelection.js';

const ids = (n) => Array.from({ length: n }, (_, i) => `v${i}`);

test('limit matches the promised 1–5 sources', () => {
  expect(MAX_SOURCE_VIDEOS).toBe(5);
});

test('adds a video while under the limit', () => {
  expect(toggleSource(ids(4), 'new')).toEqual({ selection: [...ids(4), 'new'], blocked: false });
});

test('blocks a sixth video and leaves the selection unchanged', () => {
  const full = ids(5);
  const result = toggleSource(full, 'sixth');
  expect(result.blocked).toBe(true);
  expect(result.selection).toBe(full);
});

test('deselecting still works when the selection is full', () => {
  expect(toggleSource(ids(5), 'v2')).toEqual({ selection: ['v0', 'v1', 'v3', 'v4'], blocked: false });
});

test('capSources trims an over-limit restored selection and tolerates bad input', () => {
  expect(capSources(ids(8))).toEqual(ids(5));
  expect(capSources(null)).toEqual([]);
});
