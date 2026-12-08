import { render, screen } from '@testing-library/react';
import ResultLayout from './ResultLayout.jsx';

const renderResult = (resultData) =>
  render(
    <ResultLayout
      mergeId="job-1"
      resultData={resultData}
      richOutput={{}}
      summary="A summary."
      metadata={{}}
      isFinal
      videoIds={['abcdefghijk']}
      onBack={() => {}}
      onSeek={() => {}}
    />,
  );

test('a keyword the selected clips never support is reported as such, not hidden', () => {
  renderResult({
    selected_keywords: ['inflation', 'interest rates'],
    highlight_segments: [{ start: 0, end: 30, keyword_matches: ['inflation'] }],
  });
  const coverage = screen.getByTestId('keyword-coverage');
  expect(coverage).toHaveTextContent('inflation: 1 of 1 selected clips match it — supported by selected source evidence');
  expect(coverage).toHaveTextContent('interest rates: no meaningful supporting evidence found');
});

test("the job's keyword rule decides found, passing mention and not found", () => {
  renderResult({
    selected_keywords: ['left join', 'right join', 'cross join'],
    keyword_coverage: [
      { keyword: 'left join', status: 'found' },
      { keyword: 'right join', status: 'weak' },
      { keyword: 'cross join', status: 'not_found' },
    ],
    // The structured output would call right join supported: the rule's verdict wins.
    structured_text_output: { keyword_coverage: [{ keyword: 'right join', status: 'supported' }] },
    highlight_segments: [
      { start: 0, end: 30, keyword_matches: ['left join'] },
      { start: 30, end: 60, keyword_matches: ['left join', 'right join'] },
    ],
  });
  const coverage = screen.getByTestId('keyword-coverage');
  expect(coverage).toHaveTextContent('left join: 2 of 2 selected clips match it — supported by selected source evidence');
  expect(coverage).toHaveTextContent('right join: 1 of 2 selected clips match it — only mentioned in passing in these videos');
  expect(coverage).toHaveTextContent('cross join: no meaningful supporting evidence found');
});

test('overall summaries show no keyword coverage block', () => {
  renderResult({ selected_keywords: [], highlight_segments: [] });
  expect(screen.queryByTestId('keyword-coverage')).not.toBeInTheDocument();
});

test('a chapter plays where its moment sits in the highlight video, and a cut moment is not clickable', () => {
  // Real case: chapter "08:19" of the original seeked the 322 s highlight video to its end.
  const onSeek = jest.fn();
  render(
    <ResultLayout
      mergeId="job-1"
      resultData={{ highlight_segments: [] }}
      richOutput={{ chapters: [
        { title: 'Network Edge', text: 'a', timestamp_seconds: 0, timestamp_label: '00:00', highlight_seconds: 0 },
        { title: 'Process Called', text: 'b', timestamp_seconds: 499, timestamp_label: '08:19', highlight_seconds: 273 },
        { title: 'Left Out', text: 'c', timestamp_seconds: 600, timestamp_label: '10:00', highlight_seconds: null },
      ] }}
      summary="A summary."
      metadata={{}}
      isFinal
      videoUrl="http://localhost/video.mp4"
      videoIds={['abcdefghijk']}
      onBack={() => {}}
      onSeek={onSeek}
    />,
  );
  const jump = screen.getAllByRole('button', { name: /Process Called/ });
  jump[0].click();
  expect(onSeek).toHaveBeenLastCalledWith(273);
  expect(screen.queryAllByRole('button', { name: /8:19/ })).toHaveLength(0);
  expect(screen.queryAllByRole('button', { name: /Left Out/ })).toHaveLength(0);
});

test('the length chip shows the video that was made, not the length that was asked for', () => {
  // Job 01877e5d asked for 30 min; the videos had 18 min on the keyword, so the video is 16:43.
  renderResult({ target_duration_minutes: 30, video_duration_seconds: 1003.1, highlight_segments: [] });
  expect(screen.getByText('17 min summary')).toBeInTheDocument();
  expect(screen.queryByText('30 min summary')).not.toBeInTheDocument();
});

test('without a video the chip falls back to the length asked for', () => {
  renderResult({ target_duration_minutes: 10, video_duration_seconds: 0, highlight_segments: [] });
  expect(screen.getByText('10 min summary')).toBeInTheDocument();
});

// Seen on 84d1afbe at 390px: the job status said completed before /result
// answered, so for ~0.2 s a finished job with a video offered to make one again
// (a click would start a second job).
test('no "Generate Video Highlights" while the result is still loading', () => {
  renderResult(null);
  expect(screen.queryByText('Generate Video Highlights')).not.toBeInTheDocument();
});

test('"Generate Video Highlights" is offered for a loaded result without a video', () => {
  renderResult({ highlight_segments: [] });
  expect(screen.getByText('Generate Video Highlights')).toBeInTheDocument();
});
