/**
 * Turn any FastAPI error body into a sentence safe to show a user.
 *
 * `detail` is not always a string, and assuming it is crashes the app with
 * "Objects are not valid as a React child". It arrives in three shapes:
 *
 *   1. string  — `raise HTTPException(400, "Job not found")`
 *   2. object  — `raise HTTPException(422, detail={...})`, e.g. the
 *                SUMMARY_DURATION_EXCEEDS_VIDEO payload, which carries a
 *                human-readable `message` alongside machine-readable fields
 *   3. array   — FastAPI's own request-validation errors, a list of
 *                `{loc, msg, type}` objects, returned by ANY endpoint when a
 *                field fails validation
 *
 * Server text is written by developers for many audiences, and some of it names
 * internals (jobs, tokens, field names, the model, server addresses). Only text
 * that reads as plain words reaches the screen; the rest is logged and the
 * caller's own sentence is shown instead.
 */

const DEVELOPER_TEXT = new RegExp([
  String.raw`\b(jobs?|worker|backend|localhost|endpoint|payload|manifest|token|json|null|undefined|NaN)\b`,
  String.raw`\b(traceback|exception|errno|stack trace|internal server error|policy)\b`,
  String.raw`failed to fetch|networkerror|load failed|aborterror|typeerror|cannot read propert`,
  String.raw`\b(gemini|ollama|whisper|distilbart|bart|llm|yt-?dlp|ffmpeg|mongo\w*|redis|arq|uvicorn|fastapi|pydantic|python)\b`,
  String.raw`\bapi[\s_-]?key\b`,
  String.raw`\b(HTTP|status)\s*\d{3}\b`,
  String.raw`https?://|127\.0\.0\.1|:\d{4}\b`,
  String.raw`\b[a-z]+_[a-z0-9_]+\b`,
  String.raw`[{}<>[\]]`,
].join('|'), 'i');

/** Shown when the browser cannot reach VidFusion at all. */
export const CONNECTION_ERROR = "Can't reach VidFusion right now. Check your internet connection and try again.";

/** True when the text reads as plain words a user can act on. */
export function isUserSafeMessage(text) {
  return typeof text === 'string' && text.trim().length > 0 && !DEVELOPER_TEXT.test(text);
}

/** The text itself when it is safe to show, otherwise the fallback (the text goes to the console). */
export function userSafe(text, fallback = 'Something went wrong. Please try again.') {
  if (isUserSafeMessage(text)) return text.trim();
  if (typeof text === 'string' && text.trim()) console.warn('[error shown as plain text]', text);
  return fallback;
}

export function extractErrorMessage(body, fallback = 'Something went wrong. Please try again.') {
  const detail = body?.detail;

  if (typeof detail === 'string' && detail.trim()) return userSafe(detail, fallback);

  // Structured application error: prefer the message written for humans.
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    if (typeof detail.message === 'string' && detail.message.trim()) return userSafe(detail.message, fallback);
  }

  // FastAPI request-validation errors name fields; the user gets the caller's sentence.
  if (Array.isArray(detail) && detail.length) {
    console.warn('[error shown as plain text]', detail);
    return fallback;
  }

  if (typeof body?.message === 'string' && body.message.trim()) return userSafe(body.message, fallback);

  return fallback;
}

/**
 * The structured payload itself, when the server sent one — so a caller can
 * react to `error_code` / `allowed_durations` rather than parse prose.
 * Returns null for plain string or validation-array errors.
 */
export function extractErrorDetail(body) {
  const detail = body?.detail;
  if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.error_code) {
    return detail;
  }
  return null;
}

export default extractErrorMessage;
