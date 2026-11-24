import React, { useState, useEffect } from 'react';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';
import ReelPreviewModal from './ReelPreviewModal.jsx';
import useSessionState from '../../utils/useSessionState.js';
import './reel.css';

// The preview link is signed for 15 minutes; a stored reel older than this would not play.
const REEL_FRESH_MS = 14 * 60 * 1000;

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const VOICES = [
  { id: 'en', flag: '🇺🇸', label: 'English', name: 'English', voice: 'Guy Studio Neural' },
  { id: 'ur', flag: '🇵🇰', label: 'اردو', name: 'Urdu', voice: 'Uzma Natural Neural' },
  { id: 'hi', flag: '🇮🇳', label: 'हिन्दी', name: 'Hindi', voice: 'Swara Natural Neural' },
];

// Decorative tile tints, so cards are easy to tell apart without inventing thumbnails.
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
  const [step, setStep] = useState(1);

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
          }
        }
      } catch (e) {
        // Gracefully ignore network errors if endpoint is unavailable or in mock test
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
  const dur = Math.round(selected.duration_seconds);

  const handleRender = async () => {
    setIsRendering(true);
    setError('');
    setStep(3);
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
        const detail = Array.isArray(errData.detail) ? errData.detail.map((d) => d.msg).join('; ') : errData.detail;
        throw new Error(detail || 'Failed to render 9:16 reel');
      }

      const data = await res.json();
      setRenderedReel(data);
      setModalOpen(true);
    } catch (err) {
      console.error('Reel generation error:', err);
      setError(err.message || 'Error rendering reel. Please try again.');
    } finally {
      setIsRendering(false);
    }
  };

  const pick = (idx) => { setSelectedIdx(idx); setStep(2); };
  const pickAudio = (mode) => { setAudioMode(mode); setStep(3); };

  return (
    <>
      <div className="rs">
        <div className="rs-main">
          <div className="rs-titleRow">
            <span aria-hidden="true">📱</span>
            <h3>VidFusion Shorts &amp; Reels Studio</h3>
            <span className="rs-badge">9:16 Vertical</span>
          </div>
          <p className="rs-sub">Transform key insights into a vertical short ready for YouTube Shorts, Instagram Reels &amp; TikTok.</p>

          <div className="rs-stepper" aria-label="Progress">
            {['Moment', 'Audio', 'Create'].map((label, i) => (
              <React.Fragment key={label}>
                {i > 0 && <span className="rs-bar" />}
                <span className={`rs-s${step === i + 1 ? ' on' : ''}${step > i + 1 ? ' done' : ''}`}><i>{step > i + 1 ? '✓' : i + 1}</i>{label}</span>
              </React.Fragment>
            ))}
          </div>

          <div className="rs-h"><h4>1. Select a Highlight Moment</h4><span>tap a card to preview it</span></div>
          <div className="rs-rail" role="radiogroup" aria-label="Highlight moment">
            {candidates.map((cand, idx) => {
              const isSelected = selectedIdx === idx;
              return (
                <button
                  key={cand.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className="rs-cc"
                  onClick={() => pick(idx)}
                >
                  <div className="rs-tile" style={{ background: TINTS[idx % TINTS.length] }}>
                    <span className="rs-n">{idx + 1}</span>
                    <span className="rs-d">{Math.round(cand.duration_seconds)}s</span>
                    <span className="rs-big" aria-hidden="true">▶</span>
                    <span className="rs-tick" aria-hidden="true">✓</span>
                  </div>
                  <div className="rs-info">
                    <div className="rs-when">▸ {mmss(cand.start_time)} <em>→ {mmss(cand.start_time + cand.duration_seconds)}</em></div>
                    <strong className="rs-ct">{cand.title}</strong>
                    {cand.text && <p className="rs-q">{cand.text}</p>}
                    <span className={`rs-lic${cand.is_cc_by ? ' cc' : ''}`}>{cand.license_label}</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="rs-h" style={{ marginTop: 26 }}><h4>2. Choose Audio Track</h4><span>you can change this any time</span></div>
          <div className="rs-voice" role="radiogroup" aria-label="Audio track">
            <button type="button" role="radio" aria-checked={audioMode === 'original'} className="rs-vopt" onClick={() => pickAudio('original')}>
              <span className="rs-ico" aria-hidden="true">🔊</span>
              <span>
                <b>Original Speaker Audio</b>
                <span className="rs-vd">Natural speaker voice from clip</span>
                <span className="rs-eq" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /></span>
              </span>
            </button>
            <button type="button" role="radio" aria-checked={audioMode === 'voiceover'} className="rs-vopt" onClick={() => pickAudio('voiceover')}>
              <span className="rs-ico" aria-hidden="true">🎙️</span>
              <span>
                <b>AI Narrator Voiceover</b>
                <span className="rs-vd">Studio summary narration (Fair-Use)</span>
                <span className="rs-eq" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /><i /></span>
              </span>
            </button>
          </div>

          {audioMode === 'voiceover' && (
            <div className="rs-langs">
              <span className="rs-lt">Narrator Voice &amp; Language:</span>
              <select className="rs-select" value={voiceLang} onChange={(e) => setVoiceLang(e.target.value)} aria-label="Narrator language">
                {VOICES.map((v) => (
                  <option key={v.id} value={v.id}>{`${v.flag} ${v.name} (${v.voice})`}</option>
                ))}
              </select>
              <small>Narration is trimmed to fit the clip length.</small>
            </div>
          )}

          {error && <div className="rs-error" role="alert">{error}</div>}

          <div className="rs-recap" aria-live="polite">
            {[`Clip ${selectedIdx + 1}`, `${dur}s`, audioLabel, '720 × 1280'].map((t) => <span key={t} className="rs-chip">{t}</span>)}
          </div>
          <button type="button" className="rs-gen" onClick={handleRender} disabled={isRendering}>
            <span aria-hidden="true">{isRendering ? '⚙️' : '🎬'}</span>
            <span>{isRendering ? 'Rendering 9:16 Vertical Reel (~4s)...' : 'Generate 9:16 Vertical Reel'}</span>
          </button>
          {isRendering && <div className="rs-prog" aria-hidden="true"><i /></div>}
          {renderedReel && !isRendering && (
            <div className="rs-done">
              <span className="rs-chip ok">✓ Reel ready</span>
              <button type="button" className="rs-btn" onClick={() => setModalOpen(true)}>⤢ Open preview</button>
            </div>
          )}
        </div>

        <aside className="rs-side" aria-label="Live preview">
          <p className="rs-eyebrow">Live preview</p>
          <div className="rs-device">
            <div className="rs-reel" style={{ '--tint': TINTS[selectedIdx % TINTS.length] }}>
              <div className="rs-bg" />
              <div className="rs-top"><span>{mmss(selected.start_time)} → {mmss(selected.start_time + selected.duration_seconds)}</span><span>9:16</span></div>
              <div className="rs-fg"><span>▶</span></div>
              <div className="rs-cap">{audioMode === 'voiceover' ? `🎙 ${voice.label} narration` : (selected.text || `Clip ${selectedIdx + 1}`)}</div>
              <div className="rs-rp"><i /></div>
            </div>
          </div>
          <div className="rs-specs"><span className="rs-chip">{dur}s</span><span className="rs-chip">720 × 1280</span><span className="rs-chip">{audioLabel}</span></div>
          <span className={`rs-lic${selected.is_cc_by ? ' cc' : ''}`}>{selected.license_label}</span>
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
