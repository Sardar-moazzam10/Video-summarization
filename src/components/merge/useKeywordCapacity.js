import { useEffect, useState } from 'react';
import { API, authenticatedFetch } from '../../config/api.js';

const IDLE = { status: 'idle', data: null };
const SETTLE_MS = 500;

const quote = (keywords) => keywords.map((k) => `“${k}”`).join(', ');

/**
 * How much the selected videos say about the keywords, and which lengths that can fill.
 * The server re-checks this when the summary is created; a failed check here only
 * means the picker cannot narrow the options in advance.
 */
export const useKeywordCapacity = (videoIds, keywords, enabled) => {
  const [state, setState] = useState(IDLE);
  const idsKey = videoIds.join(',');
  const keywordsKey = (keywords || []).join(',');

  useEffect(() => {
    if (!enabled || !idsKey || !keywordsKey) {
      setState(IDLE);
      return undefined;
    }
    const controller = new AbortController();
    setState({ status: 'checking', data: null });
    // Wait for the selection to settle: each check reads whole transcripts on the server.
    const timer = setTimeout(() => authenticatedFetch(API.MERGE_KEYWORD_CAPACITY(idsKey.split(','), keywordsKey.split(',')), {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`keyword check failed (${res.status})`)))) // not shown to users: logged, then replaced by a plain message
      .then((data) => setState({ status: data.status, data }))
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.warn('Keyword check unavailable; the server will check when the summary starts.', err);
        setState({ status: 'unknown', data: null });
      }), SETTLE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, idsKey, keywordsKey]);

  return state;
};

/** One readable line about the keyword check, or '' when there is nothing to say. */
export const keywordCapacityMessage = ({ status, data }) => {
  if (!data || status === 'unknown' || status === 'idle' || status === 'checking') return '';
  const all = data.keywords.map((k) => k.keyword);
  // `status` is the server's per-keyword verdict; older responses only carry `found`.
  const verdict = (k) => k.status || (k.found ? 'found' : 'not_found');
  const named = (wanted) => data.keywords.filter((k) => verdict(k) === wanted).map((k) => k.keyword);
  const found = named('found');
  const weak = named('weak');
  const missing = named('not_found');
  const covered = [...found, ...weak];
  if (status === 'not_found') {
    return `The selected videos do not talk about ${quote(all)}. Try another keyword or other videos.`;
  }
  if (status === 'too_little') {
    return `The selected videos say only ${data.keyword_duration_label} about ${quote(covered)}. Try another keyword or add videos.`;
  }
  const parts = [found.length
    ? `The selected videos say about ${data.keyword_duration_label} on ${quote(found)}.`
    : `The selected videos say about ${data.keyword_duration_label} on these keywords.`];
  if (weak.length) parts.push(`Only mentioned in passing: ${quote(weak)}.`);
  if (missing.length) parts.push(`Not found: ${quote(missing)}.`);
  return parts.join(' ');
};
