import {
  countByFilter, groupByDate, matchesQuery, targetFor, thumbUrl, timeAgo, toCard,
} from './libraryModel.js';

const NOW = new Date(2026, 10, 24, 15, 0, 0); // local time, 24 Nov 2026 15:00
const iso = (d) => d.toISOString();

describe('thumbUrl', () => {
  test('builds a YouTube thumbnail only for well-formed ids', () => {
    expect(thumbUrl('RcGyVTAoXEU')).toBe('https://i.ytimg.com/vi/RcGyVTAoXEU/mqdefault.jpg');
    expect(thumbUrl('../../evil')).toBeNull();
    expect(thumbUrl('short')).toBeNull();
    expect(thumbUrl(undefined)).toBeNull();
  });
});

describe('toCard', () => {
  test('a summary shows its video title, count and stacked thumbnails', () => {
    const card = toCard({ type: 'merge', jobId: 'j1', title: 'How to Make Stress Your Friend', videoCount: 2, videoIds: ['RcGyVTAoXEU', 'abcdefghijk'], timestamp: 't' });
    expect(card.title).toBe('How to Make Stress Your Friend');
    expect(card.meta).toBe('2 videos');
    expect(card.thumbs).toHaveLength(2);
  });

  test('keyword summaries show the keyword; legacy rows without ids get no thumbnail', () => {
    const card = toCard({ type: 'merge', jobId: 'j', title: 'T', videoCount: 1, query: 'trial and error', timestamp: 't' });
    expect(card.meta).toBe('1 video · “trial and error”');
    expect(card.thumbs).toEqual([]);
  });

  test('a summary with no title falls back to a readable label, never a job id', () => {
    const card = toCard({ type: 'merge', jobId: '5eeca0e4-2491', videoCount: 3, timestamp: 't' });
    expect(card.title).toBe('Summary of 3 videos');
    expect(card.title).not.toMatch(/5eeca0e4/);
  });

  test('searches use the query; watched videos use their thumbnail', () => {
    expect(toCard({ type: 'search', query: 'deep work', timestamp: 't' }).title).toBe('deep work');
    expect(toCard({ type: 'watch', videoId: 'RcGyVTAoXEU', title: 'Talk', timestamp: 't' }).thumbs).toHaveLength(1);
  });

  test('a video saved without a title gets a readable label, not its raw id', () => {
    expect(toCard({ type: 'watch', videoId: 'RcGyVTAoXEU', title: '', timestamp: 't' }).title).toBe('YouTube video');
    expect(toCard({ type: 'transcript-view', videoId: 'RcGyVTAoXEU', timestamp: 't' }).title).toBe('YouTube video');
  });

  test('unknown types are shown as searches instead of crashing', () => {
    expect(toCard({ type: 'weird', query: 'q', timestamp: 't' }).type).toBe('search');
  });
});

describe('targetFor', () => {
  test('opens each kind in the right place', () => {
    expect(targetFor({ type: 'merge', jobId: 'j1' })).toEqual({ to: '/merged-player/j1' });
    expect(targetFor({ type: 'watch', videoId: 'v1' })).toEqual({ to: '/video-player/v1' });
    expect(targetFor({ type: 'transcript-view', videoId: 'v 1' })).toEqual({ to: '/transcript-viewer/v%201' });
    expect(targetFor({ type: 'search', query: 'a b' }).to).toBe('/search/a%20b');
  });

  test('rows missing their target are not openable', () => {
    expect(targetFor({ type: 'merge' })).toBeNull();
    expect(targetFor({ type: 'watch' })).toBeNull();
  });
});

describe('filters and counts', () => {
  const cards = [
    toCard({ type: 'merge', jobId: 'a', title: 'Stress talk', timestamp: 't' }),
    toCard({ type: 'search', query: 'stress', timestamp: 't' }),
    toCard({ type: 'watch', videoId: 'RcGyVTAoXEU', title: 'Other', timestamp: 't' }),
  ];

  test('counts per type', () => {
    expect(countByFilter(cards)).toEqual({ all: 3, merge: 1, search: 1, watch: 1, 'transcript-view': 0 });
  });

  test('search is case-insensitive over title and meta', () => {
    expect(cards.filter((c) => matchesQuery(c, 'STRESS')).length).toBe(2);
    expect(cards.filter((c) => matchesQuery(c, '  '))).toHaveLength(3);
  });
});

describe('groupByDate', () => {
  test('buckets by calendar day and drops empty groups', () => {
    const at = (daysAgo, hour = 10) => ({ timestamp: iso(new Date(2026, 10, 24 - daysAgo, hour)), key: `${daysAgo}`, title: '', meta: '', type: 'search', thumbs: [] });
    const groups = groupByDate([at(0), at(0, 9), at(1), at(3), at(30)], NOW);
    expect(groups.map((g) => [g.label, g.cards.length])).toEqual([['Today', 2], ['Yesterday', 1], ['This week', 1], ['Earlier', 1]]);
    expect(groupByDate([], NOW)).toEqual([]);
  });
});

describe('timeAgo', () => {
  test('reads naive UTC timestamps from the API as UTC', () => {
    const now = new Date('2026-11-24T12:10:00Z');
    expect(timeAgo('2026-11-24T12:00:00', now)).toBe('10m ago');
    expect(timeAgo('2026-11-24T11:59:50', now)).toBe('10m ago');
    expect(timeAgo('2026-11-24T12:09:40', now)).toBe('Just now');
  });
});
