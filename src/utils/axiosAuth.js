import { announceRateLimited, refreshSession, REFRESH_OK } from './sessionRefresh.js';

// Auth endpoints answer 401 for "wrong password" or "bad code", which is not an expired session.
const NO_REFRESH_PATHS = /\/api\/v1\/auth\/(login|signup|send-verification-code|verify-code|reset-password|refresh|logout)\b/;

/**
 * Every axios call carries the current token, a 401 is retried once after refreshing it,
 * and a 429 tells the user how long to wait. Pages need no auth code of their own.
 */
export function installAxiosAuth(instance) {
  instance.interceptors.request.use((config) => {
    const token = localStorage.getItem('access_token');
    if (token) {
      config.headers = config.headers || {};
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });

  instance.interceptors.response.use(
    (response) => response,
    async (error) => {
      const response = error?.response;
      const config = error?.config;
      if (response?.status === 429) announceRateLimited(response.headers);
      if (
        response?.status === 401 && config && !config._authRetried
        && !NO_REFRESH_PATHS.test(config.url || '')
      ) {
        config._authRetried = true;
        if ((await refreshSession()) === REFRESH_OK) return instance.request(config);
      }
      return Promise.reject(error);
    },
  );
}
