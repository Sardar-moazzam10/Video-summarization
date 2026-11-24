import { decodeHtmlEntities } from './decodeHtml.js';

describe('decodeHtmlEntities', () => {
  test('decodes named, decimal and hex entities', () => {
    expect(decodeHtmlEntities('&quot;a&quot; &amp; b &#39;c&#39; &#x41;')).toBe('"a" & b \'c\' A');
  });

  test('decodes once, so double-encoded text keeps its inner entity', () => {
    expect(decodeHtmlEntities('&amp;quot;')).toBe('&quot;');
  });

  test('leaves unknown entities, bare ampersands and invalid code points alone', () => {
    expect(decodeHtmlEntities('&foo; Tom & Jerry &#99999999;')).toBe('&foo; Tom & Jerry &#99999999;');
  });

  test('passes through non-strings and plain text', () => {
    expect(decodeHtmlEntities(undefined)).toBeUndefined();
    expect(decodeHtmlEntities('plain')).toBe('plain');
  });

  test('does not turn text into markup', () => {
    expect(decodeHtmlEntities('&lt;script&gt;')).toBe('<script>');
  });
});
