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
