// Users are promised "Pick 1–5 sources to combine". The backend enforces the
// same number (backend/models/job.py MAX_SOURCE_VIDEOS); a test keeps them equal.
export const MAX_SOURCE_VIDEOS = 5;

export const SOURCE_LIMIT_MESSAGE =
  `You can combine up to ${MAX_SOURCE_VIDEOS} videos. Remove one to add another.`;

/**
 * Select or deselect a video.
 * Returns { selection, blocked }: `blocked` is true when adding would exceed
 * the limit, in which case `selection` is the unchanged input array.
 */
export function toggleSource(selection, videoId) {
  if (selection.includes(videoId)) {
    return { selection: selection.filter((id) => id !== videoId), blocked: false };
  }
  if (selection.length >= MAX_SOURCE_VIDEOS) {
    return { selection, blocked: true };
  }
  return { selection: [...selection, videoId], blocked: false };
}

/** Selections restored from storage may predate the limit; keep the first ones. */
export function capSources(selection) {
  return Array.isArray(selection) ? selection.slice(0, MAX_SOURCE_VIDEOS) : [];
}
