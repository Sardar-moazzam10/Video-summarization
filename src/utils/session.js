import { SESSION_STATE_PREFIX } from './useSessionState.js';

// One place that ends a session. Besides the credentials it clears the working
// state pages keep in storage, so the next person on this browser never sees the
// previous user's search results or selected videos.
const LOCAL_KEYS = ['user', 'access_token', 'refresh_token', 'searchedVideos', 'vf-active-job'];
const SESSION_KEYS = [
  'searchedVideos', 'normalSearchQuery', 'selectedForMerge',
  'keyword', 'results', 'keywordSelectedVideos',
];

export function clearSession() {
  try {
    LOCAL_KEYS.forEach((key) => localStorage.removeItem(key));
    SESSION_KEYS.forEach((key) => sessionStorage.removeItem(key));
    Object.keys(sessionStorage)
      .filter((key) => key.startsWith(SESSION_STATE_PREFIX))
      .forEach((key) => sessionStorage.removeItem(key));
  } catch {
    // Storage can be unavailable (private mode); there is nothing to clear then.
  }
}
