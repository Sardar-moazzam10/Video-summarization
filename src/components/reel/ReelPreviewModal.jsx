import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';
import useDialogA11y from '../../utils/useDialogA11y.js';
import ShellIcon from '../../shell/ShellIcon.jsx';
import './reel-modal.css';

const HASHTAGS = '#VidFusion #Shorts #AI #Summary #Knowledge';

const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// What the user may do with this short, in one plain sentence each.
const licenseOf = (reel) => {
  if (reel.safe_to_export) {
    return { tone: 'ok', title: 'Free to publish', text: 'Creative Commons (CC BY). You can post and monetize it; credit the original creator.' };
  }
  // Only shorts made before the narrator was removed can carry narration.
  if (reel.audio_mode === 'voiceover') {
    return { tone: 'note', title: 'Commentary version', text: 'The original audio is replaced by narration. Check the source’s terms before posting.' };
  }
  return { tone: 'note', title: 'Private preview', text: 'Standard license. Keep it for your own study unless you have the creator’s permission.' };
};

export default function ReelPreviewModal({ isOpen, onClose, reelData, API_BASE_URL }) {
  const [copied, setCopied] = useState(false);
  const open = Boolean(isOpen && reelData);
  const panelRef = useDialogA11y(open, onClose);

  if (!isOpen || !reelData) return null;

  // <video src> and <a href> cannot send a Bearer header, so the reel is
  // authorised by the short-lived media token returned from /render.
  const reelUrl = (download) => {
    const params = new URLSearchParams();
    if (reelData.media_token) params.set('token', reelData.media_token);
    if (download) params.set('download', 'true');
    const query = params.toString();
    return `${API_BASE_URL}${reelData.video_url}${query ? `?${query}` : ''}`;
  };
  const streamUrl = reelUrl(false);

  const copyTags = async () => {
    try {
      await navigator.clipboard.writeText(HASHTAGS);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Could not copy the hashtags:', err);
    }
  };

  const clip = reelData.candidate?.title || 'Short';
  const heading = reelData.source_title || clip;
  const license = licenseOf(reelData);
  const facts = [
    reelData.duration_seconds ? clock(reelData.duration_seconds) : null,
    '9:16 · 720 × 1280',
    reelData.audio_mode === 'voiceover' ? 'AI narrator' : 'Original audio',
  ].filter(Boolean);

  // Portal to <body>: inside the page's stacking context the fixed navbar was
  // drawn over the top of this modal. The overlay scrolls and the panel uses
  // margin:auto so a short window never clips the header or the buttons.
  return createPortal(
    <div className="rm-overlay" style={{ overflowY: 'auto' }} onClick={onClose}>
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Short preview"
        tabIndex={-1}
        className="rm-panel"
        initial={{ opacity: 0, scale: 0.96, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        onClick={(e) => e.stopPropagation()}
      >
        <button type="button" className="rm-close" onClick={onClose} aria-label="Close preview">
          <ShellIcon name="x" size={18} />
        </button>

        <div className="rm-stage">
          <div className="rm-phone">
            <video key={streamUrl} src={streamUrl} controls playsInline preload="metadata">
              <source src={streamUrl} type="video/mp4" />
              Your browser does not support video playback.
            </video>
          </div>
        </div>

        <div className="rm-side">
          <p className="rm-eyebrow"><ShellIcon name="reel" size={14} />Short preview</p>
          <h3 className="rm-title">{heading}</h3>
          {reelData.source_title && <p className="rm-clip">{clip}</p>}

          <ul className="rm-facts" aria-label="Short details">
            {facts.map((fact) => <li key={fact}>{fact}</li>)}
          </ul>

          <div className={`rm-license rm-license--${license.tone}`}>
            <ShellIcon name={license.tone === 'ok' ? 'shield' : 'lock'} size={18} />
            <div><b>{license.title}</b><span>{license.text}</span></div>
          </div>

          <div className="rm-actions">
            <a className="rm-btn rm-btn--primary" href={reelUrl(true)} download>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></svg>
              Download short
            </a>
            <button type="button" className="rm-btn" onClick={copyTags}>
              <ShellIcon name="tag" size={16} />
              {copied ? 'Copied!' : 'Copy tags'}
            </button>
          </div>
          <p className="rm-tags">{HASHTAGS}</p>
        </div>
      </motion.div>
    </div>,
    document.body
  );
}
