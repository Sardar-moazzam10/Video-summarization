import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { CONNECTION_ERROR, extractErrorMessage } from './apiError.js';

/**
 * Delete one of the user's summaries everywhere (job, Library entries, reels).
 * Resolves when it is gone (404 means it already was); throws with a message to show.
 */
export async function deleteSummary(jobId) {
  let res;
  try {
    res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
  } catch (err) {
    console.error('Delete request failed:', err);
    throw new Error(CONNECTION_ERROR);
  }
  if (res.ok || res.status === 404) return;
  let body = null;
  try { body = await res.json(); } catch { /* no JSON body: the generic message below is used */ }
  throw new Error(res.status === 409
    ? 'This summary is still being made. Delete it once it has finished.'
    : extractErrorMessage(body, 'Could not delete that summary. Please try again.'));
}
