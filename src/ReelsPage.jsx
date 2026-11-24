import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import ShellIcon from './shell/ShellIcon.jsx';
import { timeAgo, toCard } from './panel_pages/libraryModel.js';
import './panel_pages/library.css';

/**
 * Reels start from a finished summary (the reel is cut from its highlight video),
 * so this page lists the user's summaries and opens each one in its Reels studio.
 */
export default function ReelsPage() {
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const username = useMemo(() => {
    try { return JSON.parse(localStorage.getItem('user'))?.username; } catch { return undefined; }
  }, []);

  const load = useCallback(() => {
    if (!username) { setStatus('ready'); return undefined; }
    const controller = new AbortController();
    setStatus('loading');
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history/${username}`, { signal: controller.signal })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((data) => { setRows(Array.isArray(data) ? data : []); setStatus('ready'); })
      .catch((err) => { if (err.name !== 'AbortError') setStatus('error'); });
    return () => controller.abort();
  }, [username]);

  useEffect(() => load(), [load]);

  const cards = useMemo(
    () => rows.filter((r) => r.type === 'merge' && r.jobId).map(toCard),
    [rows]
  );

  return (
    <div className="vf-lib">
      <header className="vf-lib-head">
        <div>
          <h1>Reels</h1>
          <p>Turn the best moment of a summary into a vertical short for Shorts, Reels and TikTok.</p>
        </div>
        <Link to="/search-by-title" className="vf-lib-new"><ShellIcon name="plus" size={18} />New summary</Link>
      </header>

      <ol className="vf-reel-steps" aria-label="How reels work">
        <li><b>1</b>Pick a summary</li>
        <li><b>2</b>Choose the moment and audio</li>
        <li><b>3</b>Preview and download</li>
      </ol>

      {status === 'loading' && (
        <ul className="vf-lib-grid" aria-hidden="true">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="vf-lib-card vf-lib-card--skel"><div className="vf-lib-media" /><div className="vf-lib-body"><span /><span /></div></li>
          ))}
        </ul>
      )}

      {status === 'error' && (
        <div className="vf-lib-state" role="alert">
          <h2>We couldn’t load your summaries</h2>
          <p>Check your connection and try again.</p>
          <button type="button" className="vf-lib-new" onClick={load}><ShellIcon name="retry" size={18} />Try again</button>
        </div>
      )}

      {status === 'ready' && cards.length === 0 && (
        <div className="vf-lib-state">
          <div className="vf-lib-state-ic"><ShellIcon name="reel" size={30} /></div>
          <h2>Create a summary first</h2>
          <p>Reels are cut from a summary’s highlight video. Summarize a video, then come back to make a reel from it.</p>
          <Link to="/search-by-title" className="vf-lib-new"><ShellIcon name="plus" size={18} />Create a summary</Link>
        </div>
      )}

      {status === 'ready' && cards.length > 0 && (
        <section className="vf-lib-group" aria-label="Your summaries">
          <h2 className="vf-lib-gh">Make a reel from<span>{cards.length}</span></h2>
          <ul className="vf-lib-grid">
            {cards.map((card) => (
              <li key={card.key} className="vf-lib-card">
                <Link
                  className="vf-lib-open"
                  to={`/merged-player/${card.raw.jobId}?tab=reels`}
                  aria-label={`Make a reel from ${card.title}`}
                >
                  <div className="vf-lib-media">
                    {card.thumbs.length ? (
                      <div className={`vf-lib-thumbs vf-lib-thumbs--${card.thumbs.length}`} aria-hidden="true">
                        {card.thumbs.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
                      </div>
                    ) : (
                      <div className="vf-lib-ph vf-lib-ph--watch" aria-hidden="true"><ShellIcon name="reel" size={34} /></div>
                    )}
                    <span className="vf-lib-tag vf-lib-tag--watch">Make a reel</span>
                  </div>
                  <div className="vf-lib-body">
                    <h3 className="vf-lib-title">{card.title}</h3>
                    <p className="vf-lib-meta">{card.meta} · {timeAgo(card.timestamp)}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          <p className="vf-reel-note">
            A summary made without a highlight video opens on its Summary tab instead.
          </p>
        </section>
      )}
    </div>
  );
}
