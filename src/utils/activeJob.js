// The summary a user started and has not seen finish yet. Kept in localStorage so
// leaving the progress page (or reloading) never loses the way back to it.
const KEY = 'vf-active-job';
export const ACTIVE_JOB_EVENT = 'vf-active-job';

// The one promise we make about a running summary, shown wherever it comes up.
export const LEAVE_PAGE_NOTE = 'You can leave this page. We keep working, and your summary will be in your Library.';

const currentUsername = () => {
  try { return JSON.parse(localStorage.getItem('user'))?.username || null; } catch { return null; }
};

export function getActiveJob() {
  try {
    const job = JSON.parse(localStorage.getItem(KEY));
    // Scoped to the account that started it: another user on this browser must not see it.
    return job?.id && job.username === currentUsername() ? job : null;
  } catch {
    return null;
  }
}

const announce = () => window.dispatchEvent(new Event(ACTIVE_JOB_EVENT));

export function setActiveJob(id) {
  const username = currentUsername();
  if (!id || !username || getActiveJob()?.id === id) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ id, username }));
    announce();
  } catch {
    // Storage unavailable: the job still runs, there is just no reminder.
  }
}

/** Clears the reminder; with an id, only if that job is the one remembered. */
export function clearActiveJob(id) {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === null) return;
    if (id && JSON.parse(stored)?.id !== id) return;
    localStorage.removeItem(KEY);
    announce();
  } catch {
    // Nothing to clear.
  }
}
