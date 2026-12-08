// The keyword rules the server enforces (backend/services/keyword_evidence.py,
// clean_keywords), checked here first so the user learns before searching.
// The server stays the authority: it refuses the same inputs with a 422.
export const MAX_KEYWORDS = 30;
export const MAX_KEYWORD_CHARS = 80;

const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Comma-separated keywords, whitespace collapsed, repeats (any case) removed. */
export const keywordsFromInput = (value = '') => {
  const seen = new Set();
  const out = [];
  value.split(',').forEach((raw) => {
    const text = raw.split(/\s+/).filter(Boolean).join(' ');
    const key = text.toLowerCase();
    if (text && !seen.has(key)) {
      seen.add(key);
      out.push(text);
    }
  });
  return out;
};

/** What is wrong with the input, in words the user can act on, or ''. */
export const keywordInputProblem = (value = '') => {
  const keywords = keywordsFromInput(value);
  const empty = keywords.find((k) => !HAS_LETTER_OR_DIGIT.test(k));
  if (empty) return `“${empty.slice(0, 20)}” has no letters or numbers. Please type a word.`;
  const long = keywords.find((k) => k.length > MAX_KEYWORD_CHARS);
  if (long) return `Each keyword can be at most ${MAX_KEYWORD_CHARS} characters. “${long.slice(0, 30)}…” is ${long.length}.`;
  if (keywords.length > MAX_KEYWORDS) return `Please use at most ${MAX_KEYWORDS} keywords (you typed ${keywords.length}).`;
  return '';
};
