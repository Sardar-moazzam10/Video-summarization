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
  search: { label: 'Search', filter: 'Searches' },
  watch: { label: 'Watched', filter: 'Watched' },
  'transcript-view': { label: 'Transcript', filter: 'Transcripts' },
};

export const FILTERS = ['all', 'merge', 'search', 'watch', 'transcript-view'];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const toCard = (item) => {
  const type = TYPES[item.type] ? item.type : 'search';
  const ids = type === 'merge' ? (item.videoIds || []) : [item.videoId];
  const thumbs = ids.map(thumbUrl).filter(Boolean).slice(0, 3);
  let title = item.title || item.query || item.videoId || 'Untitled';
  let meta = '';
  if (type === 'merge') {
    const n = item.videoCount || (item.videoIds || []).length || 1;
    title = item.title || `Summary of ${plural(n, 'video')}`;
    meta = item.query ? `${plural(n, 'video')} · “${item.query}”` : plural(n, 'video');
  } else if (type === 'search') {
    title = item.query || item.title || 'Search';
    meta = 'Search';
  } else if (type === 'transcript-view') {
    title = item.title || 'YouTube video';
    meta = 'Transcript viewed';
  } else {
    title = item.title || 'YouTube video';
    meta = 'Watched';
  }
  return {
    key: `${item.type}:${item.jobId || item.videoId || item.query || ''}:${item.timestamp}`,
    type, title, meta, thumbs, timestamp: item.timestamp, raw: item,
  };
};

// Where opening a card goes.
export const targetFor = (item) => {
  switch (item.type) {
    case 'merge': return item.jobId ? { to: `/merged-player/${item.jobId}` } : null;
    case 'search': return { to: `/search/${encodeURIComponent(item.query || '')}`, state: { fromHistory: true } };
    case 'watch': return item.videoId ? { to: `/video-player/${encodeURIComponent(item.videoId)}` } : null;
    case 'transcript-view': return item.videoId ? { to: `/transcript-viewer/${encodeURIComponent(item.videoId)}` } : null;
    default: return null;
  }
};

export const matchesQuery = (card, query) => {
  const q = query.trim().toLowerCase();
  return !q || card.title.toLowerCase().includes(q) || card.meta.toLowerCase().includes(q);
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
