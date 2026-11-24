import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { ACTIVE_JOB_EVENT, clearActiveJob, getActiveJob } from '../utils/activeJob.js';
import { saveMergeToHistory } from '../utils/mergeHistory.js';

const POLL_MS = 5000;
const DONE = ['completed', 'partial_success'];
const FAILED = ['error', 'cancelled'];

/**
 * Follows the running summary on every page except its own, so navigating away
 * never loses it. When it finishes it is added to the Library.
 */
export default function ActiveJobPill() {
  const { pathname } = useLocation();
  const [job, setJob] = useState(getActiveJob);
  const [view, setView] = useState({ state: 'running', percent: 0 });

  useEffect(() => {
    const sync = () => setJob(getActiveJob());
    window.addEventListener(ACTIVE_JOB_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(ACTIVE_JOB_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const jobId = job?.id;
  const onOwnPage = Boolean(jobId) && (pathname === `/merged-player/${jobId}` || pathname === `/reels/${jobId}`);

  useEffect(() => {
    // The summary page runs its own polling; this one only works elsewhere.
    if (!jobId || onOwnPage) return undefined;
    setView({ state: 'running', percent: 0 });
    const controller = new AbortController();
    let timer;
    const again = () => { timer = setTimeout(check, POLL_MS); };
    async function check() {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${jobId}`, { signal: controller.signal });
        if (res.status === 404 || res.status === 403) { clearActiveJob(jobId); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (DONE.includes(data.status)) {
          const resultRes = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${jobId}/result`, { signal: controller.signal });
          if (resultRes.ok) await saveMergeToHistory(jobId, await resultRes.json());
          setView({ state: 'done', percent: 100 });
          return;
        }
        if (FAILED.includes(data.status)) { setView({ state: 'failed', percent: 0 }); return; }
        setView((prev) => ({ state: 'running', percent: Math.max(prev.percent, data.progress_percent || 0) }));
        again();
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Could not check the running summary:', err);
        again();
      }
    }
    check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, onOwnPage]);

  if (!jobId || onOwnPage) return null;

  const label = view.state === 'done' ? 'Your summary is ready'
    : view.state === 'failed' ? 'Your summary could not be created'
    : 'Summary in progress';
  const action = view.state === 'done' ? 'View it'
    : view.state === 'failed' ? 'See what happened'
    : `${view.percent}% · Open`;

  return (
    <div className={`vfs-job vfs-job--${view.state}`} role="status">
      <Link to={`/merged-player/${jobId}`} className="vfs-job-open">
        <span className={view.state === 'running' ? 'vfs-job-spin' : 'vfs-job-mark'} aria-hidden="true" />
        <span className="vfs-job-text"><b>{label}</b><small>{action}</small></span>
      </Link>
      {view.state !== 'running' && (
        <button type="button" className="vfs-job-x" aria-label="Dismiss" onClick={() => clearActiveJob(jobId)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      )}
    </div>
  );
}
