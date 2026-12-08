// Turns a chat message into one of a few fixed actions. Plain rules, no model: the same
// text always gives the same result, and the caller still validates before anything runs.
import { getSourceLimit } from '../utils/sourceSelection.js';

export const DURATIONS = [5, 10, 15, 20, 30];

const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

const WORD_COUNTS = { two: 2, three: 3, four: 4, five: 5 };

const clean = (s) => s.replace(/\s+/g, ' ').trim();
const stripQuotes = (s) => s.replace(/^["'“”‘’]+|["'“”‘’.?!]+$/g, '').trim();

const MAX_QUESTION_CHARS = 500; // the backend's limit
// A message shaped like a question: "what did he say about X", "is it good?", "explain the second point".
const QUESTION = /^(?:what|how|why|who|when|where|which|does|do|did|is|are|was|can|could|should|explain|tell me|give me|list)\b|\?\s*$/i;

const TOPIC_LEAD = /^(?:(?:for|about|on|of)\s+)?(?:(?:a\s+)?videos?\s+(?:for|about|on|of)\s+)?/i;

const KEYWORD_LEAD = /^(?:please\s+)?(?:keywords?(?:\s+(?:based\s+)?(?:search|summary))?|search\s+by\s+keywords?|find\s+by\s+keywords?)\s*(?:for|about|on|:|-)?\s*(.*)$/i;
const SEARCH_LEAD = /^(?:please\s+)?(?:search|find|look\s*up|look for|show me|get me|discover)\b\s*(.*)$/i;
// "summarize ...", "make a reel ...", "give me a summary ...": the request is the opening words.
const ACTION_LEAD = /^(?:please\s+)?(?:(?:can|could) you\s+)?(?:summari[sz]e|(?:make|create|get|give|generate)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:reel|short|tiktok|summary|digest)|reels?|shorts?|tiktok)\b/i;

/** Minutes written as "10 min", "10 minutes", "10m" or "in 10", or null when none is given. */
function readMinutes(text) {
  // "in 10" with no unit counts too: a bare number after "in" is a length, not a result number.
  const m = text.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?|m)\b/i) || text.match(/\bin\s+(\d{1,3})\b/i);
  return m ? { minutes: Number(m[1]), rest: clean(text.replace(m[0], ' ')) } : { minutes: null, rest: text };
}

/**
 * Which search results the user means: "1 and 3", "the first two", "top 3", "all", "it".
 * Returns { picks } as 1-based numbers, { error }, or null when nothing was named.
 */
export function readPicks(text, count) {
  const t = text.toLowerCase();
  // "all" as a word on its own; not the "all" inside "all-in podcast".
  if (/(?:^|\s)(?:all|every|them all|everything)(?=\s|$|[.,!?])/.test(t)) return { picks: Array.from({ length: count }, (_, i) => i + 1) };

  const top = t.match(/\b(?:top|first)\s+(\d+|two|three|four|five)\b/);
  if (top) {
    const n = top[1] in WORD_COUNTS ? WORD_COUNTS[top[1]] : Number(top[1]);
    if (!(n >= 1)) return { error: 'Which videos? Say at least one, for example “top 2”.' };
    return { picks: Array.from({ length: Math.min(n, count) }, (_, i) => i + 1) };
  }

  const found = new Set();
  for (const [word, n] of Object.entries(ORDINALS)) if (new RegExp(`\\b${word}\\b`).test(t)) found.add(n);
  for (const m of t.matchAll(/(?:^|[^\d])(\d{1,2})(?:st|nd|rd|th)?(?!\d)/g)) found.add(Number(m[1]));
  if (found.size === 0) {
    if (/\b(it|this|that|this one|that one)\b/.test(t) && count === 1) return { picks: [1] };
    return null;
  }
  const picks = [...found].sort((a, b) => a - b);
  const bad = picks.filter((n) => n < 1 || n > count);
  if (bad.length) return { error: `There ${count === 1 ? 'is only 1 result' : `are only ${count} results`}, so I can’t use number ${bad[0]}.` };
  return { picks };
}

/** A question about the open video, or null when the text is not one. "ask ..." is explicit. */
function askIntent(text, hasJob) {
  const explicit = text.match(/^ask(?:\s+the\s+video)?\s*[:,-]?\s+(.+)$/i);
  if (!explicit && !QUESTION.test(text)) return null;
  const question = explicit ? explicit[1].trim() : text;
  if (!hasJob) {
    return explicit ? { type: 'clarify', message: 'Open a finished summary first (from your Library), then ask me about it.' } : null;
  }
  if (question.length < 3) return { type: 'clarify', message: 'Ask a full question, for example “what does he say about gradients?”.' };
  if (question.length > MAX_QUESTION_CHARS) {
    return { type: 'clarify', message: `Keep the question under ${MAX_QUESTION_CHARS} characters.` };
  }
  return { type: 'ask', question };
}

/**
 * @param {string} message
 * @param {{ resultCount: number, hasJob: boolean }} context search results on screen, and whether a finished
 *   summary page is open (the only place a question about a video can be answered)
 * @returns {{ type: 'search'|'keywords'|'summarize'|'reel'|'ask'|'help'|'clarify'|'unknown', ... }}
 */
export function parseIntent(message, { resultCount = 0, hasJob = false, maxSources = getSourceLimit() } = {}) {
  const text = clean(String(message || ''));
  if (!text) return { type: 'clarify', message: 'Type what you want to do, for example “search neural networks”.' };
  const lower = text.toLowerCase();

  // Only the opening words pick the action, so a topic that merely contains "short", "summary"
  // or "keyword" ("search short videos about python") is still a plain search.

  // keyword search: "keyword search python, decorators", "keywords: ai", "search by keywords sleep"
  const kw = text.match(KEYWORD_LEAD);
  if (kw) {
    const term = stripQuotes(kw[1]);
    if (!term) return { type: 'clarify', message: 'Which keywords? For example “keyword search python, decorators”.' };
    return { type: 'keywords', query: term };
  }

  // Before the search verbs: "get me a reel from 3" opens with "get me" but is a reel request.
  const action = text.match(ACTION_LEAD);
  if (!action) {
    const search = text.match(SEARCH_LEAD);
    if (search) {
      const term = stripQuotes(search[1].replace(TOPIC_LEAD, ''));
      if (!term) return { type: 'clarify', message: 'What should I search for? For example “search neural networks”.' };
      return { type: 'search', query: term };
    }
  }

  if (action) {
    const kind = /reel|short|tiktok/i.test(action[0]) ? 'reel' : 'summarize';
    // On an open summary with nothing searched, "summarize it" is a question about that video.
    if (hasJob && resultCount === 0 && kind === 'summarize') return askIntent(`ask ${text}`, hasJob);
    if (resultCount === 0) {
      return { type: 'clarify', message: `Search for videos first, for example “search neural networks”, then tell me which ones to ${kind === 'reel' ? 'make a short from' : 'summarize'}.` };
    }
    const { minutes, rest } = readMinutes(text);
    if (minutes !== null && !DURATIONS.includes(minutes)) {
      return { type: 'clarify', message: `I can make ${DURATIONS.slice(0, -1).join(', ')} or ${DURATIONS[DURATIONS.length - 1]} minute summaries. Which one?` };
    }
    const picked = readPicks(rest, resultCount);
    if (!picked) return { type: 'clarify', message: `Which video? Say a number from the list, like “${kind === 'reel' ? 'make a short from' : 'summarize'} 2”.` };
    if (picked.error) return { type: 'clarify', message: picked.error };
    if (kind === 'reel' && picked.picks.length > 1) return { type: 'clarify', message: 'A short comes from one video. Which one?' };
    if (picked.picks.length > maxSources) {
      return { type: 'clarify', message: `There are ${resultCount} results and I can combine up to ${maxSources}. Say which ones, for example “summarize 1, 2 and 3”.` };
    }
    return { type: kind, picks: picked.picks, minutes };
  }

  if (/^(help|what can you do|commands?)\??$/.test(lower)) return { type: 'help' };

  return askIntent(text, hasJob) || { type: 'unknown' };
}
