import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { API_BASE_URL } from './config/api.js';
import './VideoCard.css';

const clock = (seconds) => {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// What the license recorded by YouTube lets the user do, in a few words. Never promises
// more than the record says: an unverified video is called unverified.
const licenseOf = (rights) => {
  const verified = rights?.verified_metadata;
  if (verified && (rights.youtube_license === 'creativeCommon' || rights.license_identifier?.includes('CC BY'))) {
    return { tone: 'cc', short: 'CC BY', line: 'Creative Commons · credit required', detail: 'Verified Creative Commons Attribution (CC BY) on YouTube. Eligible by recorded rights; attribution required.' };
  }
  if (verified && rights.youtube_license === 'youtube') {
    return { tone: 'std', short: 'Standard', line: 'Standard license · publishing not verified', detail: 'Standard YouTube License. Copyright restrictions may apply. Playback and summary allowed; publication or export not verified.' };
  }
  return { tone: 'none', short: 'Unverified', line: 'Rights not verified', detail: 'Rights were not verified with YouTube.' };
};

const VideoCard = ({ video, videosList, isSelected = false, onToggleSelectForMerge }) => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [imgError, setImgError] = useState(false);
  const username = JSON.parse(localStorage.getItem('user'))?.username;

  const snippet = video?.snippet || {};
  const title = snippet?.title || 'Title Not Available';
  const channelTitle = snippet?.channelTitle || '';
  const thumbnailUrl =
    (!imgError && (snippet?.thumbnails?.medium?.url || snippet?.thumbnails?.default?.url)) ||
    `https://img.youtube.com/vi/${video?.id?.videoId || video?.id}/mqdefault.jpg`;
  const videoId = video?.id?.videoId || video?.id;

  const saveToHistory = async (type) => {
    if (!username || !videoId) return;
    try {
      await fetch(`${API_BASE_URL}/api/v1/auth/user-history`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${localStorage.getItem('access_token') || ''}`,
        },
        body: JSON.stringify({ username, type, title, videoId, timestamp: new Date().toISOString() }),
      });
    } catch (_) {}
  };

  const handleWatchHere = async () => {
    setLoading(true);
    await saveToHistory('watch');
    // Video id in the URL so the link still works when shared or opened in a new tab.
    setTimeout(() => navigate(`/video-player/${encodeURIComponent(videoId)}`, { state: { video, videosList } }), 300);
  };

  const handleWatchYouTube = async () => {
    await saveToHistory('watch');
    window.open(`https://www.youtube.com/watch?v=${videoId}`, '_blank');
  };

  const handleSelect = () => {
    if (videoId && onToggleSelectForMerge) onToggleSelectForMerge(videoId);
  };

  const selectable = Boolean(videoId && onToggleSelectForMerge);
  const license = licenseOf(video?.rights);
  const duration = Number.isFinite(video?.duration_seconds) ? clock(video.duration_seconds) : null;

  return (
    <motion.div
      className={`vc-card vc-card--v2 ${isSelected ? 'vc-card--selected' : ''}`}
      layout
      whileHover={{ y: -4 }}
      transition={{ duration: 0.2 }}
    >
      {/* Thumbnail: the whole image selects the video */}
      <div className="vc-thumb" onClick={selectable ? handleSelect : undefined}
           style={{ cursor: selectable ? 'pointer' : 'default' }}>
        <img
          src={thumbnailUrl}
          alt=""
          className="vc-thumb-img"
          loading="lazy"
          onError={() => setImgError(true)}
        />
        <span className="vc-shade" aria-hidden="true" />
        <span className={`vc-lic vc-lic--${license.tone}`}>{license.short}</span>
        {duration && <span className="vc-dur">{duration}</span>}
        {selectable && (
          <span className={`vc-pick${isSelected ? ' is-on' : ''}`} aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12"/>
            </svg>
          </span>
        )}
      </div>

      {/* Body */}
      <div className="vc-body">
        <h3 className="vc-title" title={title}>{title}</h3>
        {channelTitle && <p className="vc-channel">{channelTitle}</p>}
        <p className={`vc-rights vc-rights--${license.tone}`} title={license.detail}>{license.line}</p>
      </div>

      {/* Footer */}
      <div className="vc-footer vc-footer--row">
        {selectable && (
          <button
            type="button"
            className={`vc-select-btn ${isSelected ? 'vc-select-btn--active' : ''}`}
            onClick={handleSelect}
            aria-pressed={isSelected}
          >
            {isSelected ? (
              <>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
                Selected
              </>
            ) : (
              <>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                Add to summary
              </>
            )}
          </button>
        )}

        <button type="button" className="vc-btn vc-btn--ghost vc-btn--fit" onClick={handleWatchHere} disabled={loading}>
          {loading ? (
            <span className="vc-spinner" />
          ) : (
            <>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>
              Watch
            </>
          )}
        </button>
        {videoId && (
          <button type="button" className="vc-btn vc-btn--ghost vc-btn--icon" onClick={handleWatchYouTube} aria-label="Open on YouTube">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.54 3.5 12 3.5 12 3.5s-7.54 0-9.38.55A3.02 3.02 0 0 0 .5 6.19C0 8.04 0 12 0 12s0 3.96.5 5.81a3.02 3.02 0 0 0 2.12 2.14C4.46 20.5 12 20.5 12 20.5s7.54 0 9.38-.55a3.02 3.02 0 0 0 2.12-2.14C24 15.96 24 12 24 12s0-3.96-.5-5.81zM9.75 15.02V8.98L15.5 12l-5.75 3.02z"/>
            </svg>
          </button>
        )}
      </div>
    </motion.div>
  );
};

export default VideoCard;
