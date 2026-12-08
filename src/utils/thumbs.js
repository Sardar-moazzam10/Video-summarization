// Thumbnails are served by our own backend, which keeps a copy on disk so saved
// work still has its pictures with no internet.
import { API_BASE_URL } from '../config/baseUrl.js';
import { authenticatedFetch } from '../config/api.js';

const YT_ID = /^[\w-]{11}$/;
const BATCH = 60;

const asked = new Set();
let pending = [];
let timer = null;

const flush = () => {
  timer = null;
  const ids = pending.splice(0, BATCH);
  if (pending.length) timer = setTimeout(flush, 1500);
  if (!localStorage.getItem('access_token')) return;
  authenticatedFetch(`${API_BASE_URL}/api/v1/youtube/thumbs/warm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ video_ids: ids }),
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }).catch((err) => {
    // Let a later page view ask again.
    ids.forEach((id) => asked.delete(id));
    console.warn('Thumbnails were not saved for offline use:', err.message);
  });
};

// Ask the backend, once per page load, to keep a copy of each thumbnail shown.
const keepCopy = (videoId) => {
  if (process.env.NODE_ENV === 'test' || asked.has(videoId)) return;
  asked.add(videoId);
  pending.push(videoId);
  if (!timer) timer = setTimeout(flush, 1500);
};

// Only well-formed YouTube ids become image URLs; anything else gets the gradient fallback.
export const thumbUrl = (videoId) => {
  if (!YT_ID.test(videoId || '')) return null;
  keepCopy(videoId);
  return `${API_BASE_URL}/api/v1/youtube/thumb/${videoId}`;
};
