import { buildMergeRequest } from './SearchPage';

test('title discovery is explicitly an overall multi-source request', () => {
  expect(buildMergeRequest(['a', 'b'], 5, ' Supervised Machine Learning ')).toEqual({
    video_ids: ['a', 'b'],
    target_duration_minutes: 5,
    generate_audio: false,
    generate_video: true,
    summary_scope: 'overall',
    source_scope: 'multi',
    origin: 'search',
    discovery_query: 'Supervised Machine Learning',
  });
});

test('title discovery single never sends semantic intent', () => {
  const request = buildMergeRequest(['a'], 10, 'Some Video Title');
  expect(request.source_scope).toBe('single');
  expect(request.summary_scope).toBe('overall');
  expect(request.summary_query).toBeUndefined();
  expect(request.query).toBeUndefined();
});

describe('preflight dialog copy', () => {
  const { preflightCopy } = require('./components/merge/PreflightDialog.jsx');
  const blocked = { ready: false, error_code: 'YOUTUBE_REQUEST_BLOCKED', error: 'YouTube is limiting requests…' };
  const noCaptions = { ready: false, error_code: 'TRANSCRIPT_UNAVAILABLE', error: 'No captions to read quickly.' };

  test('when YouTube refused every check, it says nothing was checked, once', () => {
    const copy = preflightCopy({ ready_count: 0, sources: { a: blocked, b: blocked } });
    expect(copy.title).toMatch(/couldn't check/i);
    expect(copy.note).toMatch(/YouTube/);
    expect(copy.note).toMatch(/nothing has been started/i);
    expect(copy.rowStatus(blocked)).toBe('Not checked');
  });

  test('a real per-video problem is shown on its row and the heading does not claim a block', () => {
    const copy = preflightCopy({ ready_count: 1, sources: { a: { ready: true }, b: noCaptions } });
    expect(copy.title).not.toMatch(/couldn't check/i);
    expect(copy.note).toMatch(/nothing has been started/i);
    expect(copy.rowStatus(noCaptions)).toBe('No captions to read quickly.');
    expect(copy.rowStatus({ ready: true })).toBe('Ready');
  });

  test('no internal wording reaches the user', () => {
    const copy = preflightCopy({ ready_count: 0, sources: { a: noCaptions } });
    expect(`${copy.title} ${copy.note}`).not.toMatch(/preflight|policy|merge job|sources detected/i);
  });
});
