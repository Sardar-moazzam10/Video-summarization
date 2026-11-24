// YouTube Data API returns snippet text HTML-encoded (&quot;, &amp;, &#39;).
// React escapes on render, so without decoding users see the raw codes.
// Pure string replacement on purpose: never route API text through innerHTML.
const NAMED = { quot: '"', amp: '&', apos: "'", lt: '<', gt: '>', nbsp: ' ' };

export function decodeHtmlEntities(value) {
  if (typeof value !== 'string' || !value.includes('&')) return value;
  // One pass, so "&amp;quot;" becomes "&quot;" rather than being decoded twice.
  return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec, hex, name) => {
    if (name) return Object.prototype.hasOwnProperty.call(NAMED, name.toLowerCase())
      ? NAMED[name.toLowerCase()]
      : match;
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    try {
      return String.fromCodePoint(code);
    } catch {
      return match;
    }
  });
}
