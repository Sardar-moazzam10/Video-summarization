import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import ShellIcon from './shell/ShellIcon.jsx';
import GenerationProgress from './components/progress/GenerationProgress.jsx';
import ReelStudioCard from './components/reel/ReelStudioCard.jsx';
import { progressStepIndex } from './utils/progressState.js';
import { clearActiveJob, setActiveJob } from './utils/activeJob.js';
import { saveMergeToHistory } from './utils/mergeHistory.js';
import { extractErrorMessage, userSafe } from './utils/apiError.js';
import { thumbUrl } from './panel_pages/libraryModel.js';
import './panel_pages/library.css';
import './reels-page.css';

const POLL_MS = 3000;
const MAX_POLL_FAILURES = 3;
const PICK_POLL_MS = 1500;
const DONE = ['completed', 'partial_success'];
const FAILED = ['error', 'cancelled'];
// Moments picked straight from one video have their own kind of id; anything else is a summary.
const SHORT_SET = /^sv[0-9a-f]{30}$/;
const PICK_STEPS = [['captions', 'doc', 'Reading what is said'], ['moments', 'reel', 'Choosing the best moments']];

/**
 * The moments of one video, picked right after "Get shorts". Shows the video while the
 * moments are being found, then the studio.
 */
function PickedShortsPage({ setId }) {
  const [set, setSet] = useState(null); // null until the first answer
  const [phase, setPhase] = useState('loading'); // loading | picking | ready | failed | missing
  const [message, setMessage] = useState('');
  const [retrying, setRetrying] = useState(false);
  const [round, setRound] = useState(0);
  const [hasClips, setHasClips] = useState(null);
  const failures = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const again = () => { timer = setTimeout(check, PICK_POLL_MS); };

    async function check() {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/shorts/${setId}`, { signal: controller.signal });
        if (res.status === 404 || res.status === 403) { setPhase('missing'); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        failures.current = 0;
        setSet(data);
        if (data.status === 'ready') { setPhase('ready'); return; }
        if (data.status === 'failed') { setMessage(data.message || ''); setPhase('failed'); return; }
        setPhase('picking');
        again();
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Could not check the moments:', err);
        failures.current += 1;
        if (failures.current > MAX_POLL_FAILURES) {
          setMessage('Connection lost. Check your connection and try again.');
          setPhase('failed');
          return;
        }
        again();
      }
    }

    check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [setId, round]);

  const retry = async () => {
    setRetrying(true);
    try {
      if (set?.video_id) {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/shorts`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ video_id: set.video_id, query: set.query || '', title: set.title || '' }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setMessage(extractErrorMessage(data, 'Could not start again. Please try in a moment.'));
          return;
        }
      }
      failures.current = 0;
      setPhase('loading');
      setRound((n) => n + 1);
    } catch (err) {
      console.error('Could not restart the moment search:', err);
      setMessage('Connection lost. Check your connection and try again.');
    } finally {
      setRetrying(false);
    }
  };

  const thumb = thumbUrl(set?.video_id);
  const stage = PICK_STEPS.findIndex(([key]) => key === set?.stage);

  return (
    <div className="vf-lib vf-rp">
      <Link to="/shorts" className="vf-rp-back"><ShellIcon name="chev" size={16} />All shorts</Link>

      {phase === 'loading' && <div className="vf-rp-studio-skel" aria-hidden="true" />}

      {phase === 'picking' && (
        <div className="vf-pk">
          <div className="vf-pk-card" role="status" aria-live="polite">
            <div className="vf-pk-media">
              {thumb && <img src={thumb} alt="" />}
              <span className="vf-pk-scan" aria-hidden="true" />
            </div>
            <div className="vf-pk-body">
              <h1>Finding the best moments</h1>
              {set?.title && <p>{set.title}</p>}
              <ol className="vf-pk-steps">
                {PICK_STEPS.map(([key, icon, label], i) => (
                  <li key={key} className={i < stage ? 'is-done' : i === Math.max(stage, 0) ? 'is-now' : ''}>
                    <span><ShellIcon name={icon} size={16} /></span>{label}
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <div className="vf-pk-rows" aria-hidden="true"><i /><i /><i /></div>
        </div>
      )}

      {(phase === 'failed' || phase === 'missing') && (
        <div className="vf-lib-state" role="alert">
          <div className="vf-lib-state-ic"><ShellIcon name="reel" size={30} /></div>
          <h2>{phase === 'missing' ? 'These shorts were not found' : 'No shorts from this video'}</h2>
          <p>{phase === 'missing' ? 'They may have been removed.' : message}</p>
          <div className="vf-pk-actions">
            {phase === 'failed' && (
              <button type="button" className="vf-lib-new" onClick={retry} disabled={retrying}>
                <ShellIcon name="retry" size={18} />{retrying ? 'Starting…' : 'Try again'}
              </button>
            )}
            <Link to="/shorts" className="vf-lib-ghost vf-rp-open">Pick another video</Link>
          </div>
        </div>
      )}

      {phase === 'ready' && (
        <>
          <header className="vf-lib-head">
            <div>
              <h1>Pick your short</h1>
              {set?.title && <p>{set.title}</p>}
            </div>
          </header>
          <div className="rs-wrap"><ReelStudioCard mergeId={setId} onAvailability={setHasClips} /></div>
          {hasClips === false && (
            <div className="vf-lib-state">
              <div className="vf-lib-state-ic"><ShellIcon name="reel" size={30} /></div>
              <h2>No moments to make a short from</h2>
              <Link to="/shorts" className="vf-lib-new">Pick another video</Link>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function ReelStudioPage() {
  const { jobId } = useParams();
  return SHORT_SET.test(jobId || '') ? <PickedShortsPage key={jobId} setId={jobId} /> : <SummaryShortsPage />;
}

/** The moments of one finished summary, to make shorts from. */
function SummaryShortsPage() {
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
        console.error('Could not check the shorts job:', err);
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
          backLabel="Back to Shorts"
          percent={job.percent}
          stepIndex={job.stepIndex}
          queued={job.queued}
          message={job.message}
          onBack={() => navigate('/shorts')}
        />
      </div>
    );
  }

  return (
    <div className="vf-lib vf-rp">
      <Link to="/shorts" className="vf-rp-back"><ShellIcon name="chev" size={16} />All shorts</Link>

      {job.phase === 'loading' && <div className="vf-rp-studio-skel" aria-hidden="true" />}

      {(job.phase === 'failed' || job.phase === 'missing') && (
        <div className="vf-lib-state" role="alert">
          <h2>{job.phase === 'missing' ? 'This summary was not found' : 'We could not prepare these shorts'}</h2>
          <p>{job.phase === 'missing' ? 'It may have been removed.' : job.message}</p>
          <Link to="/shorts" className="vf-lib-new">Back to Shorts</Link>
        </div>
      )}

      {job.phase === 'ready' && (
        <>
          <header className="vf-lib-head">
            <div>
              <h1>Pick your short</h1>
              {title && <p>{title}</p>}
            </div>
            <Link to={`/merged-player/${jobId}`} className="vf-lib-ghost vf-rp-open">Open the summary</Link>
          </header>

          <div className="rs-wrap"><ReelStudioCard mergeId={jobId} onAvailability={setHasClips} /></div>

          {hasClips === false && (
            <div className="vf-lib-state">
              <div className="vf-lib-state-ic"><ShellIcon name="reel" size={30} /></div>
              <h2>No moments to make a short from</h2>
              <p>This summary has no highlight video. Pick another summary, or get shorts from a new video.</p>
              <Link to="/shorts" className="vf-lib-new">Back to Shorts</Link>
            </div>
          )}
        </>
      )}
    </div>
  );
}
