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

/**
 * Remembers a running summary. `progress` ({ state: 'running'|'done'|'failed', percent })
 * is the last thing any page saw of it, so a page switch or reload starts from
 * there instead of from nothing.
 */
export function setActiveJob(id, progress) {
  const username = currentUsername();
  if (!id || !username) return;
  const known = getActiveJob();
  const same = known?.id === id;
  if (same && !progress) return;
  const next = { id, username };
  if (same) Object.assign(next, { state: known.state, percent: known.percent, step: known.step });
  if (progress) {
    // Polls can answer out of order; a running job's progress only moves forward.
    const stillRunning = progress.state === 'running' && next.state === 'running';
    Object.assign(next, {
      state: progress.state,
      percent: Math.max(stillRunning ? next.percent || 0 : 0, progress.percent || 0),
      step: progress.step === undefined ? next.step : Math.max(stillRunning ? next.step ?? -1 : -1, progress.step),
    });
    if (next.step === undefined) delete next.step;
  }
  if (same && next.state === known.state && next.percent === known.percent && next.step === known.step) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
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
