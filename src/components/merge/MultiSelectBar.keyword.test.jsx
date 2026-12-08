import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import MultiSelectBar from './MultiSelectBar';
import { keywordCapacityMessage } from './useKeywordCapacity.js';
import * as apiModule from '../../config/api';

jest.mock('../../config/api', () => ({
  API: {
    MERGE_VIDEO_DURATIONS: (ids) => `http://x/video-durations?video_ids=${ids.join(',')}`,
    MERGE_KEYWORD_CAPACITY: (ids, keywords) => `http://x/keyword-capacity?video_ids=${ids.join(',')}&keywords=${keywords.join(',')}`,
  },
  authenticatedFetch: jest.fn(),
}));

const durations = (id) => ({
  ok: true,
  json: async () => ({
    status: 'valid', durations: { [id]: 3000 }, combined_duration_label: '50m', allowed_durations: [5, 10, 15, 20, 30],
  }),
});

const respond = (id, capacity) => {
  apiModule.authenticatedFetch.mockImplementation((url) =>
    Promise.resolve(url.includes('keyword-capacity') ? { ok: true, json: async () => capacity } : durations(id)));
};

const bar = (id, onMerge = () => {}, keywords = ['brain']) => (
  <MultiSelectBar selectedVideos={[{ id, title: 'Talk' }]} onRemove={() => {}} onClear={() => {}} onMerge={onMerge} keywords={keywords} />
);

describe('MultiSelectBar keyword limits', () => {
  beforeEach(() => jest.clearAllMocks());

  test('offers only the lengths the keyword can fill and says how much was found', async () => {
    respond('kw1', {
      status: 'measured', keyword_seconds: 457, keyword_duration_label: '7m 37s', allowed_durations: [5],
      keywords: [{ keyword: 'brain', seconds: 457, found: true }],
    });
    const onMerge = jest.fn();
    render(bar('kw1', onMerge));

    expect(await screen.findByTestId('keyword-capacity-note')).toHaveTextContent('about 7m 37s on “brain”');
    const submit = screen.getByTestId('multiselectbar-submit-btn');
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    expect(onMerge).toHaveBeenCalledWith(5);
  });

  test('blocks the summary when the videos do not mention the keyword', async () => {
    respond('kw2', {
      status: 'not_found', keyword_seconds: 0, keyword_duration_label: null, allowed_durations: [],
      keywords: [{ keyword: 'quark', seconds: 0, found: false }],
    });
    render(bar('kw2', () => {}, ['quark']));

    expect(await screen.findByTestId('keyword-capacity-note')).toHaveTextContent('do not talk about “quark”');
    expect(screen.getByTestId('multiselectbar-submit-btn')).toBeDisabled();
  });

  test('keeps every length available when the check cannot be made', async () => {
    apiModule.authenticatedFetch.mockImplementation((url) =>
      Promise.resolve(url.includes('keyword-capacity') ? { ok: false, status: 500 } : durations('kw3')));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const onMerge = jest.fn();
    render(bar('kw3', onMerge));

    const submit = screen.getByTestId('multiselectbar-submit-btn');
    await waitFor(() => expect(submit).not.toBeDisabled());
    fireEvent.click(submit);
    expect(onMerge).toHaveBeenCalledWith(10);
    expect(screen.queryByTestId('keyword-capacity-note')).not.toBeInTheDocument();
    warn.mockRestore();
  });

  test('does not ask about keywords on pages that pass none', async () => {
    apiModule.authenticatedFetch.mockImplementation(() => Promise.resolve(durations('kw4')));
    render(<MultiSelectBar selectedVideos={[{ id: 'kw4', title: 'Talk' }]} onRemove={() => {}} onClear={() => {}} onMerge={() => {}} />);

    await waitFor(() => expect(screen.getByTestId('multiselectbar-submit-btn')).not.toBeDisabled());
    expect(apiModule.authenticatedFetch).toHaveBeenCalledTimes(1);
  });
});

test('names the keywords that were not found beside the ones that were', () => {
  const message = keywordCapacityMessage({
    status: 'measured',
    data: {
      keyword_duration_label: '7m 37s',
      keywords: [{ keyword: 'brain', found: true }, { keyword: 'sleep', found: false }],
    },
  });
  expect(message).toBe('The selected videos say about 7m 37s on “brain”. Not found: “sleep”.');
});

test('a keyword the videos only mention in passing is not called "not found"', () => {
  const message = keywordCapacityMessage({
    status: 'measured',
    data: {
      keyword_duration_label: '6m 10s',
      keywords: [
        { keyword: 'left join', found: true, status: 'found' },
        { keyword: 'right join', found: false, status: 'weak' },
        { keyword: 'cross join', found: false, status: 'not_found' },
      ],
    },
  });
  expect(message).toBe(
    'The selected videos say about 6m 10s on “left join”. Only mentioned in passing: “right join”. Not found: “cross join”.',
  );
});
