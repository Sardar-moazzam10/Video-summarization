// The only things the chat agent can do. Each one calls the endpoint the matching page
// already uses, with the signed-in user's own token, so the backend still enforces
// login, rights, source limits and quotas. Nothing here widens what a user may do.
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { fetchVideos } from '../youtubeApi.js';
import { extractErrorMessage } from '../utils/apiError.js';
import { getSourceLimit } from '../utils/sourceSelection.js';
import { buildMergeRequest } from '../SearchPage.js';
import { buildKeywordMergeRequest } from '../SearchByKeywordsPage.js';

export const RESULT_LIMIT = 8;
// Same floor the Reels page uses: a summary must be shorter than its source.
export const REEL_SUMMARY_MINUTES = 5;

const idOf = (v) => v?.id?.videoId || (typeof v?.id === 'string' ? v.id : '');

const toResult = (v) => ({
  id: idOf(v),
  title: v.snippet?.title || 'Untitled video',
  channel: v.snippet?.channelTitle || '',
  durationSeconds: Number.isFinite(v.duration_seconds) ? v.duration_seconds : null,
});

// Every call the agent makes gives up after this long, so a hung server never leaves the chat locked.
const REQUEST_TIMEOUT_MS = 30000;

export async function searchVideos(query) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The search took too long. Please try again.')), REQUEST_TIMEOUT_MS);
  });
  try {
    const items = await Promise.race([fetchVideos(query, { maxResults: RESULT_LIMIT, includeRights: true }), timeout]);
    if (!Array.isArray(items)) throw new Error('The search returned an unexpected answer. Please try again.');
    const seen = new Set();
    return items
      .filter((v) => idOf(v) && !seen.has(idOf(v)) && seen.add(idOf(v)))
      .slice(0, RESULT_LIMIT)
      .map(toResult);
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await authenticatedFetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  } finally {
    clearTimeout(timer);
  }
}

// Only a failed network call is a connection problem; anything else is ours and is logged by the caller.
const failureMessage = (err) => {
  if (err?.name === 'AbortError') return 'That took too long. Please try again.';
  if (err instanceof TypeError && /fetch|network/i.test(err.message || '')) {
    return 'Connection error. Check that you are online and try again.';
  }
  return 'Something went wrong. Please try again.';
};

/** @returns {Promise<{ jobId: string } | { error: string }>} */
export async function startSummary({ mode, term, videoIds, minutes }) {
  const limit = getSourceLimit(mode === 'keywords' ? 'keyword' : 'overall');
  if (!videoIds.length || videoIds.length > limit) {
    return { error: `Pick between 1 and ${limit} videos.` };
  }
  try {
    // Several sources: ask the backend which ones can be fetched before queueing any work.
    if (videoIds.length > 1) {
      const pre = await postJson('/api/v1/merge/preflight', { video_ids: videoIds });
      if (!pre.res.ok) {
        return { error: extractErrorMessage(pre.data, 'Could not check those videos. Please try again.') };
      }
      if (typeof pre.data.can_merge !== 'boolean') {
        console.error('Agent: unexpected preflight response:', pre.data);
        return { error: 'Could not check those videos. Please try again.' };
      }
      if (!pre.data.can_merge || pre.data.unavailable_video_ids?.length) {
        const n = pre.data.unavailable_video_ids?.length || 0;
        return { error: `${n || 'Some'} of those videos can’t be used right now. Try different ones.` };
      }
    }
    const body = mode === 'keywords'
      ? buildKeywordMergeRequest(videoIds, minutes, term)
      : buildMergeRequest(videoIds, minutes, term);
    const { res, data } = await postJson('/api/v1/merge', body);
    if (res.ok && data.job_id) return { jobId: data.job_id };
    return { error: extractErrorMessage(data, 'Could not start the summary. Please try again.') };
  } catch (err) {
    console.error('Agent: could not start the summary job:', err);
    return { error: failureMessage(err) };
  }
}

const ASK_TIMEOUT_MS = 60000; // the first question on a job embeds its transcript

/**
 * Asks the open summary's video a question. The backend answers only from real transcript passages.
 * @returns {Promise<{ answer: string, found: boolean, citations: object[] } | { error: string }>}
 */
export async function askVideo({ jobId, question, history }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS);
  try {
    const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/chat/${encodeURIComponent(jobId)}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, history }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && typeof data.answer === 'string') {
      return { answer: data.answer, found: Boolean(data.found), citations: Array.isArray(data.citations) ? data.citations : [] };
    }
    return { error: extractErrorMessage(data, 'Could not answer that. Please try again.') };
  } catch (err) {
    console.error('Agent: could not ask the video:', err);
    return { error: failureMessage(err) };
  } finally {
    clearTimeout(timer);
  }
}

/** Starts the short summary a reel is cut from; the reel studio opens on the job. */
export async function startReel({ videoId, term }) {
  try {
    const { res, data } = await postJson('/api/v1/merge', {
      video_ids: [videoId],
      target_duration_minutes: REEL_SUMMARY_MINUTES,
      generate_audio: false,
      generate_video: true,
      summary_scope: 'overall',
      source_scope: 'single',
      origin: 'reels',
      discovery_query: (term || '').trim() || undefined,
    });
    if (res.ok && data.job_id) return { jobId: data.job_id };
    return { error: extractErrorMessage(data, 'Could not start your shorts. Please try again.') };
  } catch (err) {
    console.error('Agent: could not start the reel job:', err);
    return { error: failureMessage(err) };
  }
}
