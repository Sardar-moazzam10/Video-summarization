import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import { fetchVideos } from './youtubeApi.js';
import { extractErrorMessage, userSafe } from './utils/apiError.js';
import useSessionState, { clearSessionState } from './utils/useSessionState.js';
import SearchBar from './SearchBar.js';
import ShellIcon from './shell/ShellIcon.jsx';
import ReelPreviewModal from './components/reel/ReelPreviewModal.jsx';
import { thumbUrl, timeAgo } from './panel_pages/libraryModel.js';
import { deleteSummary } from './utils/deleteSummary.js';
import './panel_pages/library.css';
import './reels-page.css';

// The reel is cut from a summary job; this is the shortest (fastest) summary the pipeline makes.
const REEL_SUMMARY_MINUTES = 5;
// Preview links are signed for 15 minutes; reload the list before reusing an older one.
const TOKEN_FRESH_MS = 10 * 60 * 1000;

const idOf = (v) => v?.id?.videoId || (typeof v?.id === 'string' ? v.id : '');
const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
// A summary must be shorter than its source, so a video of 5 minutes or less cannot start one.
const tooShort = (v) => Number.isFinite(v?.duration_seconds) && v.duration_seconds <= REEL_SUMMARY_MINUTES * 60;

async function getJson(path, signal) {
  const res = await authenticatedFetch(`${API_BASE_URL}${path}`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export default function ReelsPage() {
  const navigate = useNavigate();

  // --- search a video and get reels from it ---
  const [query, setQuery] = useSessionState('reels:query', '');
  const [results, setResults] = useSessionState('reels:results', null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [starting, setStarting] = useState('');

  const clearSearch = () => {
    setQuery('');
    setResults(null);
    setSearchError('');
    clearSessionState('reels:query', 'reels:results');
  };

  const runSearch = async (text) => {
    setQuery(text);
    setSearching(true);
    setSearchError('');
    try {
      const items = await fetchVideos(text, { includeRights: true });
      setResults(items.filter((v) => idOf(v)).slice(0, 8));
    } catch (err) {
      console.error('Reel search failed:', err);
      setResults(null);
      setSearchError(err?.message || 'Search failed. Please try again.');
    } finally {
      setSearching(false);
    }
  };

  const getReels = async (video) => {
    const videoId = idOf(video);
    setStarting(videoId);
    setSearchError('');
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video_ids: [videoId],
          target_duration_minutes: REEL_SUMMARY_MINUTES,
          generate_audio: false,
          generate_video: true,
          summary_scope: 'overall',
          source_scope: 'single',
          origin: 'reels',
          discovery_query: query.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.job_id) {
        // The search has done its job; the page opens fresh next time.
        clearSearch();
        navigate(`/reels/${data.job_id}`);
        return;
      }
      setSearchError(extractErrorMessage(data, 'Could not start. Please try again.'));
    } catch (err) {
      console.error('Could not start the reel job:', err);
      setSearchError('Connection error. Check that you are online and try again.');
    } finally {
      setStarting('');
    }
  };

  // --- my reels + summaries a reel can be cut from ---
  const [reels, setReels] = useState([]);
  const [sources, setSources] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const loadedAt = useRef(0);
  const [preview, setPreview] = useState(null);
  const [confirming, setConfirming] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [sourceError, setSourceError] = useState('');

  const load = useCallback(async (signal) => {
    setStatus('loading');
    try {
      const [mine, from] = await Promise.all([getJson('/api/v1/reel/mine', signal), getJson('/api/v1/reel/sources', signal)]);
      setReels(mine.reels || []);
      setSources(from.sources || []);
      loadedAt.current = Date.now();
      setStatus('ready');
      return mine.reels || [];
    } catch (err) {
      if (signal?.aborted) return [];
      console.error('Could not load reels:', err);
      setStatus('error');
      return [];
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const reelKey = (r) => `${r.job_id}:${r.reel_id}`;

  const openReel = async (reel) => {
    let current = reel;
    if (Date.now() - loadedAt.current > TOKEN_FRESH_MS) {
      const fresh = await load();
      current = fresh.find((r) => reelKey(r) === reelKey(reel));
      if (!current) return;
    }
    setPreview({ ...current, candidate: { title: current.title } });
  };

  const deleteReel = async (reel) => {
    setDeleteError('');
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/${reel.job_id}/${reel.reel_id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      setReels((prev) => prev.filter((r) => reelKey(r) !== reelKey(reel)));
    } catch (err) {
      console.error('Could not delete the reel:', err);
      setDeleteError('Could not delete that reel. Please try again.');
    } finally {
      setConfirming('');
    }
  };

  const removeSource = async (source) => {
    setSourceError('');
    try {
      await deleteSummary(source.job_id);
      setSources((prev) => prev.filter((s) => s.job_id !== source.job_id));
      setReels((prev) => prev.filter((r) => r.job_id !== source.job_id));
    } catch (err) {
      console.error('Could not delete the summary:', err);
      setSourceError(userSafe(err.message, 'Could not delete that summary. Please try again.'));
    } finally {
      setConfirming('');
    }
  };

  return (
    <div className="vf-lib vf-rp">
      <header className="vf-lib-head">
        <div>
          <h1>Reels</h1>
          <p>Turn the best moment of any video into a vertical short for Shorts, Reels and TikTok.</p>
        </div>
      </header>

      {/* 1. From any video */}
      <section className="vf-rp-make" aria-labelledby="vf-rp-make-h">
        <h2 id="vf-rp-make-h" className="vf-rp-h">Get reels from a video</h2>
        <p className="vf-rp-sub">Search a video. We find its strongest moments and open them in the reel studio.</p>
        <SearchBar initialQuery={query} busy={searching} placeholder="Search a YouTube video…" onSearch={runSearch} onClear={clearSearch} />

        {searchError && <p className="vf-rp-error" role="alert">{searchError}</p>}

        {searching && !results && (
          <ul className="vf-rp-results" aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => <li key={i} className="vf-rp-row vf-rp-row--skel"><div /><span /><span /></li>)}
          </ul>
        )}

        {results && results.length === 0 && !searching && (
          <p className="vf-rp-empty">No videos found for “{query}”. Try different words.</p>
        )}

        {results && results.length > 0 && (
          <ul className="vf-rp-results" aria-label="Search results">
            {results.map((video) => {
              const videoId = idOf(video);
              const short = tooShort(video);
              return (
                <li key={videoId} className="vf-rp-row">
                  <div className="vf-rp-thumb">
                    {thumbUrl(videoId) && <img src={thumbUrl(videoId)} alt="" loading="lazy" />}
                    {Number.isFinite(video.duration_seconds) && <span>{clock(video.duration_seconds)}</span>}
                  </div>
                  <div className="vf-rp-info">
                    <h3>{video.snippet?.title}</h3>
                    <p>{video.snippet?.channelTitle}</p>
                    {short && <p className="vf-rp-note">Needs a video longer than {REEL_SUMMARY_MINUTES} minutes.</p>}
                  </div>
                  <button
                    type="button"
                    className="vf-lib-new vf-rp-get"
                    onClick={() => getReels(video)}
                    disabled={short || Boolean(starting)}
                    aria-label={`Get reels from ${video.snippet?.title}`}
                  >
                    {starting === videoId ? <span className="vf-sr-spin" aria-hidden="true" /> : <ShellIcon name="reel" size={18} />}
                    {starting === videoId ? 'Starting…' : 'Get reels'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {status === 'error' && (
        <div className="vf-lib-state" role="alert">
          <h2>We couldn’t load your reels</h2>
          <p>Check your connection and try again.</p>
          <button type="button" className="vf-lib-new" onClick={() => load()}><ShellIcon name="retry" size={18} />Try again</button>
        </div>
      )}

      {/* 2. My reels */}
      {status !== 'error' && (
        <section className="vf-lib-group" aria-labelledby="vf-rp-mine-h">
          <h2 id="vf-rp-mine-h" className="vf-lib-gh">My reels{status === 'ready' && <span>{reels.length}</span>}</h2>
          {deleteError && <p className="vf-rp-error" role="alert">{deleteError}</p>}
          {status === 'loading' && (
            <ul className="vf-rp-grid" aria-hidden="true">
              {Array.from({ length: 4 }, (_, i) => <li key={i} className="vf-rp-reel vf-rp-reel--skel" />)}
            </ul>
          )}
          {status === 'ready' && reels.length === 0 && (
            <p className="vf-rp-empty">No reels yet. Search a video above, or pick one of your summaries below.</p>
          )}
          {status === 'ready' && reels.length > 0 && (
            <ul className="vf-rp-grid">
              {reels.map((reel) => {
                const key = reelKey(reel);
                return (
                  <li key={key} className="vf-rp-reel">
                    <button type="button" className="vf-rp-play" onClick={() => openReel(reel)} aria-label={`Play ${reel.title}`}>
                      {thumbUrl(reel.video_id) && <img src={thumbUrl(reel.video_id)} alt="" loading="lazy" />}
                      <span className="vf-rp-shade" />
                      <span className="vf-rp-playic"><ShellIcon name="play" size={20} /></span>
                      <span className="vf-rp-dur">{clock(reel.duration_seconds)}</span>
                      <span className="vf-rp-cap">
                        <b>{reel.source_title || reel.title}</b>
                        <small>{reel.source_title ? `${reel.title} · ` : ''}{reel.audio_mode === 'voiceover' ? 'AI narrator' : 'Original audio'} · {timeAgo(reel.created_at)}</small>
                      </span>
                    </button>
                    {confirming === key ? (
                      <div className="vf-rp-confirm">
                        <button type="button" className="vf-lib-danger" onClick={() => deleteReel(reel)}>Delete</button>
                        <button type="button" className="vf-lib-ghost" onClick={() => setConfirming('')}>Keep</button>
                      </div>
                    ) : (
                      <button type="button" className="vf-rp-del" onClick={() => setConfirming(key)} aria-label={`Delete ${reel.title}`}>
                        <ShellIcon name="trash" size={16} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* 3. From a summary I already have */}
      {status === 'ready' && sources.length > 0 && (
        <section className="vf-lib-group" aria-labelledby="vf-rp-src-h">
          <h2 id="vf-rp-src-h" className="vf-lib-gh">Make a reel from a summary<span>{sources.length}</span></h2>
          {sourceError && <p className="vf-rp-error" role="alert">{sourceError}</p>}
          <ul className="vf-lib-grid">
            {sources.map((source) => {
              const thumbs = source.video_ids.map(thumbUrl).filter(Boolean).slice(0, 3);
              return (
                <li key={source.job_id} className="vf-lib-card">
                  <Link className="vf-lib-open" to={`/reels/${source.job_id}`} aria-label={`Make a reel from ${source.title}`}>
                    <div className="vf-lib-media">
                      {thumbs.length ? (
                        <div className={`vf-lib-thumbs vf-lib-thumbs--${thumbs.length}`} aria-hidden="true">
                          {thumbs.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
                        </div>
                      ) : (
                        <div className="vf-lib-ph vf-lib-ph--watch" aria-hidden="true"><ShellIcon name="reel" size={34} /></div>
                      )}
                      <span className="vf-lib-tag vf-lib-tag--watch">Make a reel</span>
                    </div>
                    <div className="vf-lib-body">
                      <h3 className="vf-lib-title">{source.title}</h3>
                      <p className="vf-lib-meta">{source.video_ids.length} video{source.video_ids.length === 1 ? '' : 's'} · {timeAgo(source.updated_at)}</p>
                    </div>
                  </Link>
                  {confirming === `src:${source.job_id}` ? (
                    <div className="vf-lib-delconfirm" role="alertdialog" aria-label={`Delete ${source.title}`}>
                      <span>Delete this summary?</span>
                      <button type="button" className="vf-lib-danger" onClick={() => removeSource(source)}>Delete</button>
                      <button type="button" className="vf-lib-ghost" onClick={() => setConfirming('')}>Keep</button>
                    </div>
                  ) : (
                    <button type="button" className="vf-lib-del" onClick={() => setConfirming(`src:${source.job_id}`)} aria-label={`Delete the summary ${source.title}`}>
                      <ShellIcon name="trash" size={16} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <ReelPreviewModal isOpen={Boolean(preview)} onClose={() => setPreview(null)} reelData={preview} API_BASE_URL={API_BASE_URL} />
    </div>
  );
}
