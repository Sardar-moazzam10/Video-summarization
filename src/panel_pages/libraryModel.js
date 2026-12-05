// Pure helpers for the Library: turn raw history rows into display cards.

const YT_ID = /^[\w-]{11}$/;

// Only well-formed YouTube ids become image URLs; anything else gets the gradient fallback.
export const thumbUrl = (videoId) => (YT_ID.test(videoId || '') ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : null);

// MongoDB returns naive ISO datetimes that are UTC; without a suffix browsers read them as local.
export const parseTimestamp = (value) => {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    return new Date(`${value}Z`);
  }
  return new Date(value);
};

export const timeAgo = (value, now = new Date()) => {
  const date = parseTimestamp(value);
  const diff = Math.floor((now - date) / 1000);
  if (Number.isNaN(diff)) return '';
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

export const TYPES = {
  merge: { label: 'Summary', filter: 'Summaries' },
  reel: { label: 'Reel', filter: 'Reels' },
  search: { label: 'Search', filter: 'Searches' },
  watch: { label: 'Watched', filter: 'Watched' },
  'transcript-view': { label: 'Transcript', filter: 'Transcripts' },
};

export const FILTERS = ['all', 'merge', 'reel', 'search', 'watch', 'transcript-view'];

// The page an item was started from. Items saved before this was recorded have none.
export const ORIGINS = { search: 'Search', keyword: 'Keyword search', discover: 'Discover', reels: 'Reels' };
// Reels are a type of item (the Reels filter above), so they are not offered again as an origin.
export const ORIGIN_FILTERS = ['any', 'search', 'keyword', 'discover'];

// A rendered reel (from /reel/mine) as a library item.
export const reelToItem = (reel) => ({ ...reel, type: 'reel', origin: 'reels', timestamp: reel.created_at });

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const toCard = (item) => {
  const type = TYPES[item.type] ? item.type : 'search';
  const origin = ORIGINS[item.origin] ? item.origin : null;
  // A search keeps the id of its top result, so its card has a face too.
  // Summaries saved before duplicate IDs were collapsed can list a video twice.
  const videoIds = [...new Set(item.videoIds || [])];
  const ids = type === 'merge' || type === 'search' ? videoIds
    : type === 'reel' ? [item.video_id] : [item.videoId];
  const thumbs = ids.map(thumbUrl).filter(Boolean).slice(0, 3);
  let title = item.title || item.query || item.videoId || 'Untitled';
  let meta = '';
  if (type === 'merge') {
    const n = videoIds.length || item.videoCount || 1;
    title = item.title || `Summary of ${plural(n, 'video')}`;
    meta = [plural(n, 'video'), origin && ORIGINS[origin], item.query && `“${item.query}”`].filter(Boolean).join(' · ');
  } else if (type === 'reel') {
    title = item.source_title || item.title || 'Reel';
    meta = [item.source_title && item.title, item.audio_mode === 'voiceover' ? 'AI narrator' : 'Original audio']
      .filter(Boolean).join(' · ');
  } else if (type === 'search') {
    title = item.query || item.title || 'Search';
    meta = origin === 'keyword' ? 'Keyword search' : origin === 'search' ? 'Title search' : 'Search';
  } else if (type === 'transcript-view') {
    title = item.title || 'YouTube video';
    meta = 'Transcript viewed';
  } else {
    title = item.title || 'YouTube video';
    meta = 'Watched';
  }
  return {
    key: `${item.type}:${item.jobId || item.job_id || item.videoId || item.query || ''}:${item.reel_id || item.origin || ''}:${item.timestamp}`,
    type, origin, title, meta, thumbs, timestamp: item.timestamp, raw: item,
  };
};

// Where opening a card goes.
export const targetFor = (item) => {
  switch (item.type) {
    case 'merge': return item.jobId ? { to: `/merged-player/${item.jobId}` } : null;
    case 'search':
      // A title search reopens on the Search page; keyword (and older, unlabelled) ones on Keyword search.
      if (item.origin === 'search') return { to: '/search-by-title', state: { query: item.query || '' } };
      return { to: `/search/${encodeURIComponent(item.query || '')}`, state: { fromHistory: true } };
    case 'watch': return item.videoId ? { to: `/video-player/${encodeURIComponent(item.videoId)}` } : null;
    case 'transcript-view': return item.videoId ? { to: `/transcript-viewer/${encodeURIComponent(item.videoId)}` } : null;
    default: return null;
  }
};

export const matchesQuery = (card, query) => {
  const q = query.trim().toLowerCase();
  return !q || card.title.toLowerCase().includes(q) || card.meta.toLowerCase().includes(q);
};

export const countByOrigin = (cards) => {
  const counts = { any: cards.length };
  ORIGIN_FILTERS.slice(1).forEach((o) => { counts[o] = cards.filter((c) => c.origin === o).length; });
  return counts;
};

// Summaries of the same videos become one card: the newest, carrying the older ones as `versions`.
export const groupVersions = (cards) => {
  const firstOf = new Map();
  const out = [];
  cards.forEach((card) => {
    const ids = card.type === 'merge' ? (card.raw.videoIds || []) : [];
    if (!ids.length) { out.push(card); return; }
    const key = [...ids].sort().join(',');
    const first = firstOf.get(key);
    if (first) { first.versions.push(card); return; }
    const head = { ...card, versions: [] };
    firstOf.set(key, head);
    out.push(head);
  });
  return out;
};

export const countByFilter = (cards) => {
  const counts = { all: cards.length };
  FILTERS.slice(1).forEach((f) => { counts[f] = cards.filter((c) => c.type === f).length; });
  return counts;
};

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

// Today / Yesterday / This week / Earlier, in the given (already newest-first) order.
export const groupByDate = (cards, now = new Date()) => {
  const today = startOfDay(now).getTime();
  const DAY = 86400000;
  const buckets = [['Today', []], ['Yesterday', []], ['This week', []], ['Earlier', []]];
  cards.forEach((card) => {
    const t = startOfDay(parseTimestamp(card.timestamp)).getTime();
    const age = Math.round((today - t) / DAY);
    buckets[age <= 0 ? 0 : age === 1 ? 1 : age < 7 ? 2 : 3][1].push(card);
  });
  return buckets.filter(([, list]) => list.length).map(([label, list]) => ({ label, cards: list }));
};
