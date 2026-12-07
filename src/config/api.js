/**
 * API Configuration - Central source of truth
 */

import { clearSession } from '../utils/session.js';
import { announceRateLimited, refreshSession, REFRESH_OK, REFRESH_UNAVAILABLE } from '../utils/sessionRefresh.js';
import { API_BASE_URL } from './baseUrl.js';

// Backend API base URL
export { API_BASE_URL };

export const authHeaders = (extra = {}) => {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('access_token') : null;
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
};

function endSessionAsExpired() {
  if (typeof window === 'undefined') return;
  // Same clean-up as signing out, so the next person on this browser does not
  // inherit search results or selections.
  clearSession();
  if (!window.location.pathname.startsWith('/login')) {
    window.location.href = '/login?expired=1';
  }
}

export const authenticatedFetch = async (url, options = {}) => {
  const finalUrl = (typeof url === 'string' && url.startsWith('/')) ? `${API_BASE_URL}${url}` : url;
  // Headers are rebuilt per attempt so a retry carries the refreshed token.
  const send = () => fetch(finalUrl, { ...options, headers: authHeaders(options.headers || {}) });

  let response = await send();

  if (response.status === 401) {
    const outcome = await refreshSession();
    if (outcome === REFRESH_OK) response = await send();
    // Offline or a server error while refreshing says nothing about the session: keep it.
    if (response.status === 401 && outcome !== REFRESH_UNAVAILABLE) endSessionAsExpired();
  }

  if (response.status === 429) announceRateLimited(response.headers);

  return response;
};

// API Endpoints
export const API = {
  // Auth
  LOGIN: `${API_BASE_URL}/api/v1/auth/login`,
  SIGNUP: `${API_BASE_URL}/api/v1/auth/signup`,
  REFRESH: `${API_BASE_URL}/api/v1/auth/refresh`,

  // User
  USER: (username) => `${API_BASE_URL}/api/v1/auth/user/${username}`,
  USERS: `${API_BASE_URL}/api/v1/auth/users`,
  UPDATE_USER: (username) => `${API_BASE_URL}/api/v1/auth/user/update/${username}`,
  UPDATE_PASSWORD: (username) => `${API_BASE_URL}/api/v1/auth/user/update-password/${username}`,
  DELETE_USER: (username) => `${API_BASE_URL}/api/v1/auth/user/delete/${username}`,

  // History
  USER_HISTORY: (username) => `${API_BASE_URL}/api/v1/auth/user-history/${username}`,
  USER_HISTORY_ADD: `${API_BASE_URL}/api/v1/auth/user-history`,
  USER_HISTORY_DELETE: (username) => `${API_BASE_URL}/api/v1/auth/user-history/delete/${username}`,
  USER_HISTORY_DELETE_ONE: `${API_BASE_URL}/api/v1/auth/user-history/delete-one`,

  // Transcript
  TRANSCRIPT: (videoId) => `${API_BASE_URL}/api/v1/transcript/${videoId}`,
  TRANSCRIPT_QUERY: (videoId) => `${API_BASE_URL}/api/v1/transcript?videoId=${videoId}`,
  TRANSCRIPT_COMPILE: `${API_BASE_URL}/api/v1/transcript/compile`,
  SUMMARIZE: `${API_BASE_URL}/api/v1/summarize`,

  // Merge
  MERGE: `${API_BASE_URL}/api/v1/merge`,
  MERGE_STATUS: (jobId) => `${API_BASE_URL}/api/v1/merge/${jobId}`,
  MERGE_RESULT: (jobId) => `${API_BASE_URL}/api/v1/merge/${jobId}/result`,
  MERGE_AUDIO: (jobId) => `${API_BASE_URL}/api/v1/merge/${jobId}/audio`,
  MERGE_STREAM: (jobId) => `${API_BASE_URL}/api/v1/merge/${jobId}/stream`,
  MERGE_EXPORT: (jobId, format) => `${API_BASE_URL}/api/v1/merge/${jobId}/export?format=${format}`,
  MERGE_PROFILES: `${API_BASE_URL}/api/v1/merge/profiles`,
  MERGE_PREFLIGHT: `${API_BASE_URL}/api/v1/merge/preflight`,
  // Real media duration per video, plus which summary lengths it allows.
  MERGE_VIDEO_DURATIONS: (videoIds) =>
    `${API_BASE_URL}/api/v1/merge/video-durations?video_ids=${encodeURIComponent(videoIds.join(','))}`,
  MERGE_KEYWORD_CAPACITY: (videoIds, keywords) =>
    `${API_BASE_URL}/api/v1/merge/keyword-capacity?video_ids=${encodeURIComponent(videoIds.join(','))}&keywords=${encodeURIComponent(keywords.join(','))}`,

  // Chat
  CHAT: `${API_BASE_URL}/api/v1/chat`,
};

export default API;
