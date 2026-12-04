import { useEffect, useSyncExternalStore } from 'react';
import { API_BASE_URL } from '../config/api.js';

// How many videos one summary may combine. The backend owns the numbers
// (MAX_SOURCES_OVERALL / MAX_SOURCES_KEYWORD in .env) and enforces them; these
// defaults only cover the moment before /merge/limits answers, or if it fails.
// "overall" = title search, Discover, assistant; "keyword" = keyword search.
export const DEFAULT_SOURCE_LIMIT = 3;

let limits = { overall: DEFAULT_SOURCE_LIMIT, keyword: DEFAULT_SOURCE_LIMIT };
let loading = null;
const listeners = new Set();

const valid = (n) => Number.isInteger(n) && n >= 1 && n <= 5;

export function loadSourceLimits() {
  if (!loading) {
    loading = Promise.resolve()
      .then(() => fetch(`${API_BASE_URL}/api/v1/merge/limits`))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        limits = {
          overall: valid(data?.overall) ? data.overall : limits.overall,
          keyword: valid(data?.keyword) ? data.keyword : limits.keyword,
        };
        listeners.forEach((fn) => fn());
      })
      .catch((err) => {
        console.warn('Could not load source limits, using defaults:', err.message);
        loading = null; // try again next time a page asks
      });
  }
  return loading;
}

export const getSourceLimit = (scope = 'overall') => limits[scope === 'keyword' ? 'keyword' : 'overall'];

/** Test hook: set limits directly. */
export function setSourceLimits(next) {
  limits = { ...limits, ...next };
  listeners.forEach((fn) => fn());
}

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Current limit for a summary type; re-renders when the backend value arrives. */
export function useSourceLimit(scope = 'overall') {
  useEffect(() => { loadSourceLimits(); }, []);
  return useSyncExternalStore(subscribe, () => getSourceLimit(scope));
}

export const sourceLimitMessage = (limit) =>
  `You can combine up to ${limit} videos. Remove one to add another.`;

/**
 * Select or deselect a video.
 * Returns { selection, blocked }: `blocked` is true when adding would exceed
 * the limit, in which case `selection` is the unchanged input array.
 */
export function toggleSource(selection, videoId, limit = getSourceLimit()) {
  if (selection.includes(videoId)) {
    return { selection: selection.filter((id) => id !== videoId), blocked: false };
  }
  if (selection.length >= limit) {
    return { selection, blocked: true };
  }
  return { selection: [...selection, videoId], blocked: false };
}

/** Selections restored from storage may predate the limit; keep the first ones. */
export function capSources(selection, limit = getSourceLimit()) {
  return Array.isArray(selection) ? selection.slice(0, limit) : [];
}
