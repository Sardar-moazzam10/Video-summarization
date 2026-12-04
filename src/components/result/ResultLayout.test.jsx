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
