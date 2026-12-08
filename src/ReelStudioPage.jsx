import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import ShellIcon from './shell/ShellIcon.jsx';
import GenerationProgress from './components/progress/GenerationProgress.jsx';
import ReelStudioCard from './components/reel/ReelStudioCard.jsx';
import { progressStepIndex } from './utils/progressState.js';
import { clearActiveJob, setActiveJob } from './utils/activeJob.js';
import { saveMergeToHistory } from './utils/mergeHistory.js';
import { userSafe } from './utils/apiError.js';
import './panel_pages/library.css';
import './reels-page.css';

const POLL_MS = 3000;
const MAX_POLL_FAILURES = 3;
const DONE = ['completed', 'partial_success'];
const FAILED = ['error', 'cancelled'];

/**
 * The reel studio for one summary. Reached from the Reels page: either for a finished
 * summary, or right after "Get reels", in which case it shows the progress until the
 * clips exist.
 */
export default function ReelStudioPage() {
  const { jobId } = useParams();
  const navigate = useNavigate();
  const [job, setJob] = useState({ phase: 'loading', percent: 0, stepIndex: -1, message: '' });
  const [title, setTitle] = useState('');
  const [hasClips, setHasClips] = useState(null); // null until the studio has looked
  const failures = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const again = () => { timer = setTimeout(check, POLL_MS); };

    async function check() {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${jobId}`, { signal: controller.signal });
        if (res.status === 404 || res.status === 403) { setJob((j) => ({ ...j, phase: 'missing' })); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        failures.current = 0;

        if (FAILED.includes(data.status)) {
          clearActiveJob(jobId);
          setJob((j) => ({ ...j, phase: 'failed', message: userSafe(data.error, 'This summary could not be created.') }));
          return;
        }
        if (DONE.includes(data.status)) {
          clearActiveJob(jobId);
          const resultRes = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${jobId}/result`, { signal: controller.signal });
          if (resultRes.ok) {
            const result = await resultRes.json();
            const ids = result.used_video_ids || result.video_ids || [];
            setTitle(ids.map((id) => result.source_titles?.[id]).filter(Boolean)[0] || '');
            saveMergeToHistory(jobId, result);
          }
          setJob((j) => ({ ...j, phase: 'ready' }));
          return;
        }
        // Remembered while it runs, so leaving this page keeps the way back.
        setActiveJob(jobId, { state: 'running', percent: data.progress_percent || 0, step: progressStepIndex(data.status) });
        setJob((j) => ({
          phase: 'running',
          queued: data.status === 'queued',
          percent: Math.max(j.percent, data.progress_percent || 0),
          stepIndex: Math.max(j.stepIndex, progressStepIndex(data.status)),
          message: data.stage_message || '',
        }));
        again();
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Could not check the reel job:', err);
        failures.current += 1;
        if (failures.current > MAX_POLL_FAILURES) {
          setJob((j) => ({ ...j, phase: 'failed', message: 'Connection lost. Check your connection and refresh to try again.' }));
          return;
        }
        again();
      }
    }

    check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId]);

  if (job.phase === 'running') {
    return (
      <div className="vf-lib vf-rp">
        <GenerationProgress
          title="Finding the best moments"
          backLabel="Back to Reels"
          percent={job.percent}
          stepIndex={job.stepIndex}
          queued={job.queued}
          message={job.message}
          onBack={() => navigate('/reels')}
        />
      </div>
    );
  }

  return (
    <div className="vf-lib vf-rp">
      <Link to="/reels" className="vf-rp-back"><ShellIcon name="chev" size={16} />All reels</Link>

      {job.phase === 'loading' && <div className="vf-rp-studio-skel" aria-hidden="true" />}

      {(job.phase === 'failed' || job.phase === 'missing') && (
        <div className="vf-lib-state" role="alert">
          <h2>{job.phase === 'missing' ? 'This summary was not found' : 'We could not prepare this reel'}</h2>
          <p>{job.phase === 'missing' ? 'It may have been removed.' : job.message}</p>
          <Link to="/reels" className="vf-lib-new">Back to Reels</Link>
        </div>
      )}

      {job.phase === 'ready' && (
        <>
          <header className="vf-lib-head">
            <div>
              <h1>Reel studio</h1>
              {title && <p>{title}</p>}
            </div>
            <Link to={`/merged-player/${jobId}`} className="vf-lib-ghost vf-rp-open">Open the summary</Link>
          </header>

          <div className="rs-wrap"><ReelStudioCard mergeId={jobId} onAvailability={setHasClips} /></div>

          {hasClips === false && (
            <div className="vf-lib-state">
              <div className="vf-lib-state-ic"><ShellIcon name="reel" size={30} /></div>
              <h2>No clips to make a reel from</h2>
              <p>This summary has no highlight video. Pick another summary, or get reels from a new video.</p>
              <Link to="/reels" className="vf-lib-new">Back to Reels</Link>
            </div>
          )}
        </>
      )}
    </div>
  );
}
