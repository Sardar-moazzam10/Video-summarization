/**
 * Every call to our API must go through authenticatedFetch (or the axios interceptor).
 * A page that attaches its own "Authorization: Bearer <token>" uses a token read at render
 * time and, on a 401, signs the user out instead of refreshing it. That is how a user
 * sitting on the search page past the token lifetime loses their selection on "Summarize".
 */
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..');
// config/api.js and axiosAuth build the header; punctuateText talks to a third-party API.
const ALLOWED = new Set(['config/api.js', 'utils/axiosAuth.js', 'utils/punctuateText.js']);

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(js|jsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

test('no page attaches its own bearer token to API requests', () => {
  const offenders = sourceFiles(SRC)
    .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
    .filter((rel) => !ALLOWED.has(rel))
    .filter((rel) => /Authorization\s*:|Authorization['"]\s*:/.test(fs.readFileSync(path.join(SRC, rel), 'utf8')));
  expect(offenders).toEqual([]);
});
