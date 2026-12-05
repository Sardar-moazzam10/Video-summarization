import { tokenExpiryMs } from './sessionRefresh.js';

// A link this close to expiry is renewed rather than used: a long video or a
// slow download would outlive it.
const RENEW_MARGIN_MS = 30 * 1000;

/** True when the link's media token has lapsed or is about to. */
export function mediaLinkExpired(url, now = Date.now()) {
  let token;
  try {
    token = new URL(url, 'http://localhost').searchParams.get('token');
  } catch {
    return false;
  }
  const expiry = token ? tokenExpiryMs(token) : null;
  return expiry !== null && expiry - now < RENEW_MARGIN_MS;
}
