import React, { useState, useEffect, useRef } from 'react';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';
import ReelPreviewModal from './ReelPreviewModal.jsx';
import useSessionState from '../../utils/useSessionState.js';
import ShellIcon from '../../shell/ShellIcon.jsx';
import { thumbUrl } from '../../panel_pages/libraryModel.js';
import { extractErrorMessage, userSafe } from '../../utils/apiError.js';
import './reel.css';

// The preview link is signed for 15 minutes; a stored short older than this would not play.
const REEL_FRESH_MS = 14 * 60 * 1000;
const POLL_MS = 2000;
const MAX_POLL_FAILURES = 4;
const YT_ID = /^[\w-]{11}$/;
const FAILED = "We couldn't make this short. Please try again.";
const FOCUS_NAMES = ['Left', 'Left of centre', 'Centre', 'Right of centre', 'Right'];

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Fallback tints for a moment whose source video has no usable thumbnail.
const TINTS = [
  'radial-gradient(circle at 25% 20%, rgba(168,85,247,.65), rgba(37,99,235,.35) 60%, #0b0e22)',
  'radial-gradient(circle at 75% 25%, rgba(236,72,153,.55), rgba(99,102,241,.35) 60%, #0b0e22)',
  'radial-gradient(circle at 30% 75%, rgba(34,197,94,.45), rgba(37,99,235,.35) 60%, #0b0e22)',
  'radial-gradient(circle at 70% 70%, rgba(245,158,11,.5), rgba(168,85,247,.35) 60%, #0b0e22)',
];

const Glyph = ({ d }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const SOUND = <><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16.5 8.5a5 5 0 010 7" /></>;
const CLOCK = <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>;
const CHECK = <path d="M5 12l5 5 9-10" />;
const FILL = <rect x="7" y="3" width="10" height="18" rx="2.5" fill="currentColor" stroke="none" />;
const FIT = <><rect x="7" y="3" width="10" height="18" rx="2.5" /><rect x="7" y="9" width="10" height="6" fill="currentColor" stroke="none" /></>;
const CC = <><rect x="3" y="6" width="18" height="12" rx="3" /><path d="M10.5 10.5a2 2 0 100 3M16.5 10.5a2 2 0 100 3" /></>;

// The moment as it plays on YouTube, from its start to its end. A moment placed on the
// merged highlight video has no position in a YouTube video, so it cannot be watched this way.
const watchUrl = (cand) => {
  if (!cand || cand.timeline === 'highlight' || !YT_ID.test(cand.video_id || '')) return null;
  const start = Math.max(0, Math.floor(cand.start_time || 0));
  const end = Math.ceil((cand.start_time || 0) + (cand.duration_seconds || 0));
  return `https://www.youtube.com/embed/${encodeURIComponent(cand.video_id)}?start=${start}&end=${end}&autoplay=1&rel=0&playsinline=1`;
};

export default function ReelStudioCard({ mergeId, onAvailability }) {
  const [candidates, setCandidates] = useState([]);
  // The choice, the look, a short being made and the finished short are kept per video,
  // so leaving the page does not discard them.
  const [selectedIdx, setSelectedIdx] = useSessionState(`reel:${mergeId}:clip`, 0);
  const [look, setLook] = useSessionState(`reel:${mergeId}:look`, { framing: 'fill', focus: 50, captions: true });
  const [pending, setPending] = useSessionState(`reel:${mergeId}:pending`, null);
  const [storedReel, setStoredReel] = useSessionState(`reel:${mergeId}:rendered`, null);
  const renderedReel = storedReel && Date.now() - storedReel.savedAt < REEL_FRESH_MS ? storedReel.reel : null;
  const [modalOpen, setModalOpen] = useState(false);
  const [watching, setWatching] = useState(false);
  const [starting, setStarting] = useState(false);
  const deviceRef = useRef(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    if (!mergeId) return;

    const fetchCandidates = async () => {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/${mergeId}/candidates`);
        if (res.ok) {
          const data = await res.json();
          if (alive && data.candidates && data.candidates.length > 0) {
            setCandidates(data.candidates);
            onAvailability?.(true);
            return;
          }
        }
        if (alive) onAvailability?.(false);
      } catch (e) {
        console.error('Could not load the moments for shorts:', e);
        if (alive) onAvailability?.(false);
      }
    };

    fetchCandidates();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeId]);

  // A short is made on the server in the background: ask how it is going until it is done.
  // Runs again after a reload, so a short started before leaving is picked up on return.
  const pendingId = pending?.reel_id;
  useEffect(() => {
    if (!pendingId) return undefined;
    let alive = true;
    let timer;
    let failures = 0;

    const finish = (reel, message) => {
      setPending(null);
      if (reel) {
        setStoredReel({ reel, savedAt: Date.now() });
        setWatching(false);
        setModalOpen(true);
      } else {
        setError(message);
      }
    };

    const check = async () => {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/${mergeId}/render/${pendingId}`);
        if (!alive) return;
        if (res.status === 404) { finish(null, FAILED); return; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!alive) return;
        failures = 0;
        if (data.status === 'ready') { finish(data); return; }
        if (data.status === 'failed') { finish(null, userSafe(data.message, FAILED)); return; }
        setPending((p) => (p && p.stage !== data.stage ? { ...p, stage: data.stage } : p));
      } catch (err) {
        if (!alive) return;
        console.error('Could not check the short being made:', err);
        failures += 1;
        if (failures > MAX_POLL_FAILURES) {
          finish(null, 'Connection lost. Your short may still be finishing: look under My shorts.');
          return;
        }
      }
      timer = setTimeout(check, POLL_MS);
    };

    check();
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeId, pendingId]);

  if (!candidates || candidates.length === 0) {
    return null;
  }

  const shownIdx = candidates[selectedIdx] ? selectedIdx : 0;
  const selected = candidates[shownIdx];
  const selectedThumb = thumbUrl(selected.video_id);
  const selectedWatch = watchUrl(selected);
  const fill = look.framing === 'fill';
  const captions = Boolean(look.captions && selected.has_captions);
  const made = Boolean(renderedReel)
    && renderedReel.candidate?.id === selected.id
    && (renderedReel.framing || 'fit') === look.framing
    && (!fill || renderedReel.focus === look.focus)
    && Boolean(renderedReel.captions) === captions;
  const busy = starting || Boolean(pending);
  const sample = (selected.text || '').split(/\s+/).slice(0, 4).join(' ');

  const pick = (idx, watch = false) => {
    setSelectedIdx(idx);
    setWatching(watch);
    setError('');
    // On a phone the moments sit below the preview: bring the player into view.
    if (watch) deviceRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  };
  const change = (part) => { setLook({ ...look, ...part }); setWatching(false); };

  const handleRender = async () => {
    setStarting(true);
    setError('');
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/${mergeId}/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_idx: shownIdx,
          candidate_id: selected.id,
          framing: look.framing,
          focus: fill ? look.focus : 50,
          captions,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractErrorMessage(data, FAILED));

      if (data.status === 'ready') {
        setStoredReel({ reel: data, savedAt: Date.now() });
        setWatching(false);
        setModalOpen(true);
      } else {
        setPending({ reel_id: data.reel_id, stage: data.stage });
      }
    } catch (err) {
      console.error('Short generation error:', err);
      setError(userSafe(err.message, FAILED));
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <div className="rs">
        <div className="rs-main">
          <div className="rs-h"><h4>Best moments</h4><span>{candidates.length} found</span></div>
          <div className="rs-rail" role="radiogroup" aria-label="Moment">
            {candidates.map((cand, idx) => {
              const isSelected = shownIdx === idx;
              const thumb = thumbUrl(cand.video_id);
              const canWatch = Boolean(watchUrl(cand));
              return (
                <div key={cand.id} className={`rs-cc${isSelected ? ' is-on' : ''}`}>
                  <button type="button" role="radio" aria-checked={isSelected} className="rs-pick" onClick={() => pick(idx)}>
                    <span className="rs-tile" style={thumb ? undefined : { background: TINTS[idx % TINTS.length] }}>
                      {thumb && <img src={thumb} alt="" loading="lazy" />}
                      <span className="rs-n">{idx + 1}</span>
                      <span className="rs-d">{Math.round(cand.duration_seconds)}s</span>
                    </span>
                    <span className="rs-info">
                      <span className="rs-when">
                        {mmss(cand.start_time)} <em>to {mmss(cand.start_time + cand.duration_seconds)}</em>
                        {cand.matches_search && <i className="rs-hit"><ShellIcon name="search" size={11} />Matches your search</i>}
                      </span>
                      <strong className="rs-ct">{cand.title}</strong>
                      {cand.text && <span className="rs-q">{cand.text}</span>}
                    </span>
                  </button>
                  {canWatch && (
                    <button type="button" className="rs-watch" onClick={() => pick(idx, true)} aria-label={`Watch moment ${idx + 1}: ${cand.title}`}>
                      <ShellIcon name="play" size={14} /><span>Watch</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {error && <div className="rs-error" role="alert">{error}</div>}
        </div>

        <aside className="rs-side" aria-label="Your short">
          <div className="rs-device" ref={deviceRef}>
            {/* While a moment plays from YouTube the player keeps its own shape. */}
            <div className={`rs-reel${fill && !watching ? ' is-fill' : ''}`} style={{ '--tint': TINTS[shownIdx % TINTS.length], '--focus': `${look.focus}%` }}>
              {selectedThumb ? <img className="rs-bg" src={selectedThumb} alt="" /> : <div className="rs-bg" />}
              <span className="rs-chip rs-chip--top">{mmss(selected.start_time)} · {Math.round(selected.duration_seconds)}s</span>
              <div className="rs-fg">
                {watching && selectedWatch ? (
                  <iframe
                    key={selectedWatch}
                    src={selectedWatch}
                    title={`Moment ${shownIdx + 1}: ${selected.title}`}
                    allow="autoplay; encrypted-media; picture-in-picture"
                    allowFullScreen
                  />
                ) : (
                  <>
                    {selectedThumb && <img src={selectedThumb} alt="" />}
                    {selectedWatch && (
                      <button type="button" className="rs-playbtn" onClick={() => setWatching(true)} aria-label="Watch this moment">
                        <ShellIcon name="play" size={18} />
                      </button>
                    )}
                  </>
                )}
              </div>
              {captions && !watching && sample && <span className="rs-capline" aria-hidden="true">{sample}</span>}
            </div>
          </div>

          <div className="rs-brief">
            <div className="rs-look">
              <div className="rs-seg" role="radiogroup" aria-label="Framing">
                <button type="button" role="radio" aria-checked={fill} className={fill ? 'is-on' : ''} onClick={() => change({ framing: 'fill' })} disabled={busy}>
                  <Glyph d={FILL} /><span>Fill<em> screen</em></span>
                </button>
                <button type="button" role="radio" aria-checked={!fill} className={fill ? '' : 'is-on'} onClick={() => change({ framing: 'fit' })} disabled={busy}>
                  <Glyph d={FIT} /><span>Whole<em> picture</em></span>
                </button>
              </div>
              {fill && (
                <label className="rs-focus">
                  <span>Left</span>
                  <input
                    type="range" min="0" max="100" step="25" value={look.focus} disabled={busy}
                    aria-label="Which part of the picture to keep" aria-valuetext={FOCUS_NAMES[look.focus / 25]}
                    onChange={(e) => change({ focus: Number(e.target.value) })}
                  />
                  <span>Right</span>
                </label>
              )}
              {selected.has_captions && (
                <button type="button" role="switch" aria-checked={captions} className={`rs-switch${captions ? ' is-on' : ''}`} onClick={() => change({ captions: !captions })} disabled={busy}>
                  <Glyph d={CC} /><span>Captions</span><i aria-hidden="true" />
                </button>
              )}
            </div>

            <ul className="rs-facts" aria-label="Short details">
              <li><Glyph d={SOUND} />Original audio</li>
              <li><Glyph d={CLOCK} />{Math.round(selected.duration_seconds)}s · 9:16</li>
              <li className={selected.is_cc_by ? 'ok' : 'note'} title={(selected.license_label || '').replace(/^[^A-Za-z]+/, '')}>
                <ShellIcon name={selected.is_cc_by ? 'shield' : 'lock'} size={15} />{selected.is_cc_by ? 'Free to publish' : 'Private preview'}
              </li>
            </ul>

            {made && !busy ? (
              <button type="button" className="rs-gen rs-gen--done" onClick={() => setModalOpen(true)}>
                <Glyph d={CHECK} />Open the finished short
              </button>
            ) : (
              <button type="button" className="rs-gen" onClick={handleRender} disabled={busy}>
                {!busy ? 'Create short' : pending?.stage === 'rendering' ? 'Making your short…' : 'Getting the moment…'}
              </button>
            )}
            {busy && (
              <div className="rs-wait" role="status">
                <div className="rs-prog" aria-hidden="true"><i /></div>
                <span>You can leave this page. It will be under My shorts.</span>
              </div>
            )}
          </div>
        </aside>
      </div>

      <ReelPreviewModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        reelData={renderedReel}
        API_BASE_URL={API_BASE_URL}
      />
    </>
  );
}
