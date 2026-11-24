import { API_BASE_URL, authenticatedFetch } from '../config/api.js';

/**
 * Adds a finished summary to the Library. Safe to call more than once:
 * the backend keeps one entry per job id.
 */
export function saveMergeToHistory(mergeId, result) {
  let username;
  try { username = JSON.parse(localStorage.getItem('user'))?.username; } catch { username = undefined; }
  if (!username || !mergeId || !result) return Promise.resolve(false);
  const vids = result.used_video_ids || result.video_ids || [];
  // The library shows the video title (not a sentence of the summary) so entries are recognisable.
  const names = vids.map((id) => result.source_titles?.[id]).filter(Boolean);
  const title = names.length === 0
    ? `Summary of ${vids.length} video${vids.length !== 1 ? 's' : ''}`
    : names.length === 1 ? names[0] : `${names[0]} + ${names.length - 1} more`;
  return authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username,
      type: 'merge',
      jobId: mergeId,
      title,
      videoCount: vids.length,
      videoIds: vids.slice(0, 5),
      ...(result.query ? { query: result.query } : {}),
      timestamp: new Date().toISOString(),
    }),
  }).then((res) => res.ok).catch((err) => {
    console.error('Could not save the summary to the library:', err);
    return false;
  });
}
