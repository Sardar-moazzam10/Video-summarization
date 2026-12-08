/**
 * Words meant for developers must not reach the screen: server addresses,
 * error codes, internal names ("job", "worker", "backend") or the AI models.
 *
 * Scans every string and JSX text in the app's source (not tests, not console
 * or thrown-for-logging lines) and fails on the first such word. Text that
 * really is internal (URLs, ids, class names) does not contain these words.
 */
import fs from 'fs';
import path from 'path';

const SRC = __dirname;
const SKIP_DIRS = new Set(['__mocks__', 'admin_pages', 'legacy_archive']);
// The filter's own word list.
const SKIP_FILES = new Set([path.join('utils', 'apiError.js')]);
const DEVELOPER_WORDS = /\b(backend|localhost|worker|jobs?|HTTP \d{3}|Gemini|Ollama|Whisper|DistilBART|BGE|FAISS|NLLB|CLIP|TF-IDF|LLM)\b|Request failed \(|failed with HTTP|\(\$\{\w+\.status\}\)/;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : sourceFiles(full);
    if (!/\.(js|jsx|mjs)$/.test(entry.name) || /\.test\.|setupTests/.test(entry.name)) return [];
    if (SKIP_FILES.has(path.relative(SRC, full))) return [];
    return [full];
  });
}

/** Strings and JSX text in a file, with comments and log-only lines removed. */
function visibleText(code) {
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line)
      && !/console\.(log|warn|error|info|debug)\(/.test(line)
      && !line.includes('// not shown to users'))
    .map((line) => line.replace(/\s\/\/.*$/, ''))
    .join('\n');
  const literals = stripped.match(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g) || [];
  const jsxText = (stripped.match(/>[^<>{}\n]*[A-Za-z][^<>{}\n]*</g) || []).map((t) => t.slice(1, -1));
  return [...literals, ...jsxText].filter((t) => !looksLikeCode(t));
}

/** Routes, URLs, imports and class-name lists: text in quotes that is never read by a user. */
function looksLikeCode(text) {
  const body = text.replace(/^[`'"]|[`'"]$/g, '');
  if (/^(\.{0,2}\/|@|https?:\/\/)|\$\{API_BASE_URL\}/.test(body)) return true;
  const tokens = body.trim().split(/\s+/);
  return tokens.every((tok) => /^[a-z0-9_$.{}:-]+$/.test(tok) && /[-_$]/.test(tok));
}

describe('text shown to users', () => {
  const files = sourceFiles(SRC);

  test('the scan covers the app', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  test.each(files.map((f) => [path.relative(SRC, f), f]))('%s has no developer words', (_name, file) => {
    const hits = visibleText(fs.readFileSync(file, 'utf8')).filter((t) => DEVELOPER_WORDS.test(t));
    expect(hits).toEqual([]);
  });
});
