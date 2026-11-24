import { useEffect, useState } from 'react';

// Keys under this prefix are working state; clearSession() removes them all on sign-out.
export const SESSION_STATE_PREFIX = 'vf:';

/**
 * Forget stored values once the work they belong to is finished (a summary was started,
 * the search box was cleared), so the page opens fresh next time instead of on stale results.
 */
export function clearSessionState(...names) {
  try {
    names.forEach((name) => sessionStorage.removeItem(SESSION_STATE_PREFIX + name));
  } catch {
    // Storage blocked: nothing was kept in the first place.
  }
}

/**
 * useState that survives leaving the page and reloading, for this browser tab.
 * Used for work the user would otherwise have to redo (results, selections, a rendered reel).
 */
export default function useSessionState(name, initial) {
  const key = SESSION_STATE_PREFIX + name;
  const [value, setValue] = useState(() => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw === null ? initial : JSON.parse(raw);
    } catch {
      return initial;
    }
  });

  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Over quota or storage blocked: the page still works, the value just isn't kept.
    }
  }, [key, value]);

  return [value, setValue];
}
