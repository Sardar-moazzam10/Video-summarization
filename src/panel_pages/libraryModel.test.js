import {
  countByFilter, groupByDate, matchesQuery, targetFor, thumbUrl, timeAgo, toCard,
} from './libraryModel.js';
import { API_BASE_URL } from '../config/baseUrl.js';

const NOW = new Date(2026, 10, 24, 15, 0, 0); // local time, 24 Nov 2026 15:00
const iso = (d) => d.toISOString();

describe('thumbUrl', () => {
  test('builds a thumbnail URL only for well-formed ids', () => {
    expect(thumbUrl('RcGyVTAoXEU')).toBe(`${API_BASE_URL}/api/v1/youtube/thumb/RcGyVTAoXEU`);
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
    expect(countByFilter(cards)).toEqual({ all: 3, merge: 1, reel: 0, search: 1, watch: 1, 'transcript-view': 0 });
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

describe('origins, reels and versions', () => {
  const { countByOrigin, groupVersions, reelToItem } = require('./libraryModel.js');

  test('a summary card names the page it was made in', () => {
    const card = toCard({ type: 'merge', jobId: 'j', title: 'A talk', videoIds: ['abcdefghijk'], origin: 'keyword', query: 'svm', timestamp: 't' });
    expect(card.origin).toBe('keyword');
    expect(card.meta).toBe('1 video · Keyword search · “svm”');
    expect(toCard({ type: 'merge', jobId: 'j', origin: 'made-up', timestamp: 't' }).origin).toBeNull();
  });

  test('a search card shows its top result and reopens on the page it came from', () => {
    const title = { type: 'search', query: 'deep work', origin: 'search', videoIds: ['abcdefghijk'], timestamp: 't' };
    expect(toCard(title).thumbs).toEqual([`${API_BASE_URL}/api/v1/youtube/thumb/abcdefghijk`]);
    expect(toCard(title).meta).toBe('Title search');
    expect(targetFor(title)).toEqual({ to: '/search-by-title', state: { query: 'deep work' } });
    expect(targetFor({ ...title, origin: 'keyword' }).to).toBe('/search/deep%20work');
    expect(targetFor({ type: 'search', query: 'old' }).to).toBe('/search/old');
  });

  test('a rendered reel becomes a library card', () => {
    const card = toCard(reelToItem({
      job_id: 'j', reel_id: 'clip_0_original', title: 'Key Clip 1', source_title: 'A talk',
      video_id: 'abcdefghijk', audio_mode: 'original', created_at: '2026-11-25T10:00:00',
    }));
    expect(card).toMatchObject({ type: 'reel', origin: 'reels', title: 'A talk', meta: 'Key Clip 1 · Original audio' });
    expect(card.timestamp).toBe('2026-11-25T10:00:00');
  });

  test('repeat summaries of the same videos fold into the newest', () => {
    const make = (jobId, videoIds) => toCard({ type: 'merge', jobId, videoIds, timestamp: jobId });
    const grouped = groupVersions([make('new', ['a', 'b']), make('other', ['c']), make('old', ['b', 'a']), toCard({ type: 'search', query: 'q', timestamp: 't' })]);
    expect(grouped.map((c) => c.raw.jobId || c.raw.query)).toEqual(['new', 'other', 'q']);
    expect(grouped[0].versions.map((c) => c.raw.jobId)).toEqual(['old']);
  });

  test('counts per origin, leaving unlabelled items out of every origin', () => {
    const cards = [{ origin: 'keyword' }, { origin: 'keyword' }, { origin: null }];
    expect(countByOrigin(cards)).toEqual({ any: 3, search: 0, keyword: 2, discover: 0 });
  });
});

// Summaries saved before duplicate IDs were collapsed (96395e7) list the same
// video several times; the card showed "4 videos" and repeated thumbnails
// (React duplicate-key warning). A video counts once.
test('a summary that lists a video twice counts and shows it once', () => {
  const card = toCard({ type: 'merge', videoIds: ['aaaaaaaaaaa', 'aaaaaaaaaaa', 'aaaaaaaaaaa', 'bbbbbbbbbbb'], videoCount: 4, timestamp: 't' });
  expect(card.title).toBe('Summary of 2 videos');
  expect(card.meta).toMatch(/^2 videos/);
  expect(card.thumbs).toHaveLength(2);
  expect(new Set(card.thumbs).size).toBe(2);
});
