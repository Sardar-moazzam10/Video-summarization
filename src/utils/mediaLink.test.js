import { mediaLinkExpired } from './mediaLink.js';

const tok = (exp) => `h.${btoa(JSON.stringify({ exp })).replace(/=+$/, '')}.s`;
const now = 1_700_000_000_000;

test('a link whose token has lapsed or is about to is expired', () => {
  expect(mediaLinkExpired(`/v?token=${tok(now / 1000 - 1)}`, now)).toBe(true);
  expect(mediaLinkExpired(`/v?token=${tok(now / 1000 + 10)}`, now)).toBe(true);
});

test('a fresh link, or one with no readable token, is not', () => {
  expect(mediaLinkExpired(`/v?token=${tok(now / 1000 + 900)}`, now)).toBe(false);
  expect(mediaLinkExpired('/v?access=preview', now)).toBe(false);
  expect(mediaLinkExpired('/v?token=garbage', now)).toBe(false);
});
