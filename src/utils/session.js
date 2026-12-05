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
  } catch {
    // Storage can be unavailable (private mode); there is nothing to clear then.
  }
  clearTabWorkingState();
}

/** This tab's working state only; the signed-in account (shared by all tabs) stays. */
export function clearTabWorkingState() {
  try {
    SESSION_KEYS.forEach((key) => sessionStorage.removeItem(key));
    Object.keys(sessionStorage)
      .filter((key) => key.startsWith(SESSION_STATE_PREFIX))
      .forEach((key) => sessionStorage.removeItem(key));
  } catch {
    // Storage can be unavailable (private mode); there is nothing to clear then.
  }
}

/** True when the access token is missing, malformed or past its expiry. */
export function isTokenExpired(token) {
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(
      atob(base64).split('').map((c) => `%${(`00${c.charCodeAt(0).toString(16)}`).slice(-2)}`).join('')
    );
    const { exp } = JSON.parse(json);
    return !exp || Date.now() >= exp * 1000;
  } catch {
    return true;
  }
}

/** The signed-in user, or null: a stored user counts only while its token is still valid. */
export function currentUser() {
  try {
    const user = JSON.parse(localStorage.getItem('user'));
    return user && typeof user === 'object' && !isTokenExpired(localStorage.getItem('access_token')) ? user : null;
  } catch {
    return null;
  }
}

export const homeFor = (user) => (user?.role === 'admin' ? '/admin-account-info' : '/search-by-title');
