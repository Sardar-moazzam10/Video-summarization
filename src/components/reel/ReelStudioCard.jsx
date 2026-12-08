import React, { useState, useEffect } from 'react';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';
import ReelPreviewModal from './ReelPreviewModal.jsx';
import useSessionState from '../../utils/useSessionState.js';
import ShellIcon from '../../shell/ShellIcon.jsx';
import { thumbUrl } from '../../panel_pages/libraryModel.js';
import { extractErrorMessage, userSafe } from '../../utils/apiError.js';
import './reel.css';

// The preview link is signed for 15 minutes; a stored reel older than this would not play.
const REEL_FRESH_MS = 14 * 60 * 1000;

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const VOICES = [
  { id: 'en', flag: '🇺🇸', label: 'English', name: 'English', voice: 'Guy Studio Neural' },
  { id: 'ur', flag: '🇵🇰', label: 'اردو', name: 'Urdu', voice: 'Uzma Natural Neural' },
  { id: 'hi', flag: '🇮🇳', label: 'हिन्दी', name: 'Hindi', voice: 'Swara Natural Neural' },
];

// The license label arrives with a leading symbol; the studio shows its words only.
const plainLicense = (label) => (label || '').replace(/^[^A-Za-z]+/, '');

// Fallback tints for a clip whose source video has no usable thumbnail.
const TINTS = [
  'radial-gradient(circle at 25% 20%, rgba(168,85,247,.65), rgba(37,99,235,.35) 60%, #0b0e22)',
  'radial-gradient(circle at 75% 25%, rgba(236,72,153,.55), rgba(99,102,241,.35) 60%, #0b0e22)',
  'radial-gradient(circle at 30% 75%, rgba(34,197,94,.45), rgba(37,99,235,.35) 60%, #0b0e22)',
  'radial-gradient(circle at 70% 70%, rgba(245,158,11,.5), rgba(168,85,247,.35) 60%, #0b0e22)',
];

export default function ReelStudioCard({ mergeId, onAvailability }) {
  const [candidates, setCandidates] = useState([]);
  // Choices and the finished reel are kept per summary, so leaving the page does not discard them.
  const [selectedIdx, setSelectedIdx] = useSessionState(`reel:${mergeId}:clip`, 0);
  const [audioMode, setAudioMode] = useSessionState(`reel:${mergeId}:audio`, 'original'); // 'original' or 'voiceover'
  const [voiceLang, setVoiceLang] = useSessionState(`reel:${mergeId}:voice`, 'en');       // 'en', 'ur', 'hi'
  const [isRendering, setIsRendering] = useState(false);
  const [storedReel, setStoredReel] = useSessionState(`reel:${mergeId}:rendered`, null);
  const renderedReel = storedReel && Date.now() - storedReel.savedAt < REEL_FRESH_MS ? storedReel.reel : null;
  const setRenderedReel = (reel) => setStoredReel(reel ? { reel, savedAt: Date.now() } : null);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState('');

  // Fetch candidate moments on mount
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
        console.error('Could not load reel clips:', e);
        if (alive) onAvailability?.(false);
      }
    };

    fetchCandidates();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeId]);

  if (!candidates || candidates.length === 0) {
    return null; // Gracefully omit if no candidates exist
  }

  const selected = candidates[selectedIdx] || candidates[0];
  const voice = VOICES.find((v) => v.id === voiceLang) || VOICES[0];
  const audioLabel = audioMode === 'voiceover' ? `AI narrator · ${voice.label}` : 'Original audio';

  const handleRender = async () => {
    setIsRendering(true);
    setError('');
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/${mergeId}/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidate_idx: selectedIdx,
          audio_mode: audioMode,
          voice_language: voiceLang,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(extractErrorMessage(errData, "We couldn't make this reel. Please try again."));
      }

      const data = await res.json();
      setRenderedReel(data);
      setModalOpen(true);
    } catch (err) {
      console.error('Reel generation error:', err);
      setError(userSafe(err.message, "We couldn't make this reel. Please try again."));
    } finally {
      setIsRendering(false);
    }
  };


  const selectedThumb = thumbUrl(selected.video_id);

  return (
    <>
      <div className="rs">
        <div className="rs-main">
          <div className="rs-h"><h4>Pick the moment</h4><span>{candidates.length} suggested clip{candidates.length === 1 ? '' : 's'}</span></div>
          <div className="rs-rail" role="radiogroup" aria-label="Highlight moment">
            {candidates.map((cand, idx) => {
              const isSelected = selectedIdx === idx;
              const thumb = thumbUrl(cand.video_id);
              return (
                <button
                  key={cand.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className="rs-cc"
                  onClick={() => setSelectedIdx(idx)}
                >
                  <div className="rs-tile" style={thumb ? undefined : { background: TINTS[idx % TINTS.length] }}>
                    {thumb && <img src={thumb} alt="" loading="lazy" />}
                    <span className="rs-d">{Math.round(cand.duration_seconds)}s</span>
                  </div>
                  <div className="rs-info">
                    <div className="rs-when">{mmss(cand.start_time)} <em>to {mmss(cand.start_time + cand.duration_seconds)}</em></div>
                    <strong className="rs-ct">{cand.title}</strong>
                    {cand.text && <p className="rs-q">{cand.text}</p>}
                  </div>
                  <span className="rs-tick" aria-hidden="true"><ShellIcon name="arrow" size={14} /></span>
                </button>
              );
            })}
          </div>

          <div className="rs-h" style={{ marginTop: 26 }}><h4>Choose the sound</h4></div>
          <div className="rs-voice" role="radiogroup" aria-label="Audio track">
            <button type="button" role="radio" aria-checked={audioMode === 'original'} className="rs-vopt" onClick={() => setAudioMode('original')}>
              <span className="rs-ico" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12" /></svg>
              </span>
              <span>
                <b>Original Speaker Audio</b>
                <span className="rs-vd">The speaker’s own voice from the clip</span>
              </span>
            </button>
            <button type="button" role="radio" aria-checked={audioMode === 'voiceover'} className="rs-vopt" onClick={() => setAudioMode('voiceover')}>
              <span className="rs-ico" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></svg>
              </span>
              <span>
                <b>AI Narrator Voiceover</b>
                <span className="rs-vd">A narrator reads the summary of this moment</span>
              </span>
            </button>
          </div>

          {audioMode === 'voiceover' && (
            <div className="rs-langs">
              <span className="rs-lt">Narrator Voice &amp; Language:</span>
              <select className="rs-select" value={voiceLang} onChange={(e) => setVoiceLang(e.target.value)} aria-label="Narrator language">
                {VOICES.map((v) => (
                  <option key={v.id} value={v.id}>{`${v.name} (${v.voice})`}</option>
                ))}
              </select>
              <small>Narration is trimmed to fit the clip length.</small>
            </div>
          )}

          {error && <div className="rs-error" role="alert">{error}</div>}
        </div>

        <aside className="rs-side" aria-label="Your reel">
          <div className="rs-device">
            <div className="rs-reel" style={{ '--tint': TINTS[selectedIdx % TINTS.length] }}>
              {selectedThumb ? <img className="rs-bg" src={selectedThumb} alt="" /> : <div className="rs-bg" />}
              <div className="rs-fg">{selectedThumb && <img src={selectedThumb} alt="" />}</div>
            </div>
          </div>
          <div className="rs-brief">
            <span>720 × 1280 · {audioLabel}</span>
            <span className={`rs-lic${selected.is_cc_by ? ' cc' : ''}`}>{plainLicense(selected.license_label)}</span>
          </div>
          <button type="button" className="rs-gen" onClick={handleRender} disabled={isRendering}>
            {isRendering ? 'Creating your reel…' : renderedReel ? 'Create again' : 'Create reel'}
          </button>
          {isRendering && <div className="rs-prog" aria-hidden="true"><i /></div>}
          {renderedReel && !isRendering && (
            <button type="button" className="rs-btn rs-btn--wide" onClick={() => setModalOpen(true)}>
              <ShellIcon name="play" size={14} />Open the finished reel
            </button>
          )}
        </aside>
      </div>

      {/* 9:16 Smartphone Mockup Modal */}
      <ReelPreviewModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        reelData={renderedReel}
        API_BASE_URL={API_BASE_URL}
      />
    </>
  );
}
