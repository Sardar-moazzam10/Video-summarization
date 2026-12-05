import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import { extractErrorMessage } from './utils/apiError.js';

/**
 * The transcript lines of a video. An empty list means the video has no
 * transcript (404); any other failure throws, so it is never shown as
 * "No transcript available" when the server or network is the problem.
 */
export const fetchTranscript = async (videoId) => {
  let response;
  try {
    response = await authenticatedFetch(
      `${API_BASE_URL}/api/v1/transcript?videoId=${encodeURIComponent(videoId)}`
    );
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  }
  if (response.status === 404) return [];
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const fallback = 'The transcript could not be loaded. Please try again.';
    // A 4xx detail is written for users; a 5xx body is server internals.
    throw new Error(response.status >= 500 ? fallback : extractErrorMessage(data, fallback));
  }
  // Backend returns { transcript: [...], source, cached }
  return Array.isArray(data) ? data : data?.transcript || [];
};
