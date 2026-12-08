import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import { fetchRecommended, fetchVideos } from './youtubeApi.js';
import { extractErrorMessage, userSafe } from './utils/apiError.js';
import useSessionState, { clearSessionState } from './utils/useSessionState.js';
import SearchBar from './SearchBar.js';
import ShellIcon from './shell/ShellIcon.jsx';
import ReelPreviewModal from './components/reel/ReelPreviewModal.jsx';
import { thumbUrl, timeAgo } from './panel_pages/libraryModel.js';
import { deleteSummary } from './utils/deleteSummary.js';
import './panel_pages/library.css';
import './reels-page.css';

// A video needs at least this much speech to hold a moment worth cutting (the server enforces it).
const MIN_VIDEO_SECONDS = 60;
// Preview links are signed for 15 minutes; reload the list before reusing an older one.
const TOKEN_FRESH_MS = 10 * 60 * 1000;
const REFRESH_MS = 4000;

const idOf = (v) => v?.id?.videoId || (typeof v?.id === 'string' ? v.id : '');
const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const tooShort = (v) => Number.isFinite(v?.duration_seconds) && v.duration_seconds < MIN_VIDEO_SECONDS;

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
      console.error('Shorts search failed:', err);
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
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/shorts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Only a search the user typed steers the picks; a suggested video has none.
        body: JSON.stringify({
          video_id: videoId,
          query: results ? query.trim().slice(0, 120) : '',
          title: (video.snippet?.title || '').slice(0, 200),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.set_id) {
        // The search has done its job; the page opens fresh next time.
        clearSearch();
        navigate(`/shorts/${data.set_id}`);
        return;
      }
      setSearchError(extractErrorMessage(data, 'Could not start. Please try again.'));
    } catch (err) {
      console.error('Could not start the shorts job:', err);
      setSearchError('Connection error. Check that you are online and try again.');
    } finally {
      setStarting('');
    }
  };

  // Videos the server already holds, shown before the first search so the page never opens empty.
  const [ideas, setIdeas] = useState([]);
  useEffect(() => {
    let alive = true;
    fetchRecommended('search').then((data) => {
      if (alive) setIdeas((data?.items || []).filter((v) => idOf(v)).slice(0, 4));
    });
    return () => { alive = false; };
  }, []);

  // --- my shorts + summaries a short can be cut from ---
  const [reels, setReels] = useState([]);
  const [sources, setSources] = useState([]);
  const [picked, setPicked] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const loadedAt = useRef(0);
  const [preview, setPreview] = useState(null);
  const [confirming, setConfirming] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [sourceError, setSourceError] = useState('');

  const load = useCallback(async (signal, quiet = false) => {
    if (!quiet) setStatus('loading');
    try {
      const [mine, from, sets] = await Promise.all([
        getJson('/api/v1/reel/mine', signal),
        // A quiet refresh is only waiting for a short or a pick; the summaries have not changed.
        quiet ? null : getJson('/api/v1/reel/sources', signal),
        // The page works without this list, so its failure does not take the page down.
        getJson('/api/v1/reel/shorts', signal).catch((err) => {
          if (!signal?.aborted) console.warn('Could not load the videos already picked:', err);
          return { sets: [] };
        }),
      ]);
      setReels(mine.reels || []);
      if (from) setSources(from.sources || []);
      setPicked(sets.sets || []);
      loadedAt.current = Date.now();
      setStatus('ready');
      return mine.reels || [];
    } catch (err) {
      if (signal?.aborted) return [];
      console.error('Could not load shorts:', err);
      setStatus('error');
      return [];
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // While a short or a pick is still being made, look again so it turns up without a reload.
  const waiting = reels.some((r) => r.status === 'rendering') || picked.some((s) => s.status === 'picking');
  useEffect(() => {
    if (!waiting || status !== 'ready') return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => load(controller.signal, true), REFRESH_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [waiting, status, reels, picked, load]);

  const reelKey = (r) => `${r.job_id}:${r.reel_id}`;

  const openReel = async (reel) => {
    let current = reel;
    if (Date.now() - loadedAt.current > TOKEN_FRESH_MS) {
      const fresh = await load(undefined, true);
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
      console.error('Could not delete the short:', err);
      setDeleteError('Could not delete that short. Please try again.');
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

  const step = starting ? 3 : results ? 2 : 1;
  const shown = results || (searching ? null : ideas);

  const videoCard = (video) => {
    const videoId = idOf(video);
    const short = tooShort(video);
    const busy = starting === videoId;
    return (
      <li key={videoId} className={`vf-sh-card${short ? ' is-off' : ''}`}>
        <div className="vf-sh-thumb">
          {thumbUrl(videoId) && <img src={thumbUrl(videoId)} alt="" loading="lazy" />}
          {Number.isFinite(video.duration_seconds) && <span className="vf-sh-len">{clock(video.duration_seconds)}</span>}
          {short && <span className="vf-sh-flag">Needs a video of at least a minute</span>}
        </div>
        <div className="vf-sh-body">
          <h3>{video.snippet?.title}</h3>
          <p>{video.snippet?.channelTitle}</p>
        </div>
        <button
          type="button"
          className="vf-sh-get"
          onClick={() => getReels(video)}
          disabled={short || Boolean(starting)}
          aria-label={`Get shorts from ${video.snippet?.title}`}
        >
          {busy ? <span className="vf-sr-spin" aria-hidden="true" /> : <ShellIcon name="reel" size={18} />}
          {busy ? 'Starting…' : 'Get shorts'}
        </button>
      </li>
    );
  };

  return (
    <div className="vf-lib vf-rp">
      {/* 1. Search a topic, pick a video */}
      <section className="vf-sh-hero" aria-labelledby="vf-sh-h">
        <div className="vf-sh-hero-top">
          <div>
            <h1 id="vf-sh-h">Shorts</h1>
            <p>Search a topic, pick a video, get its best moments as vertical shorts.</p>
          </div>
          <ol className="vf-sh-steps" aria-label="How it works">
            {[['search', 'Search'], ['film', 'Pick a video'], ['reel', 'Get shorts']].map(([icon, label], i) => (
              <li key={label} className={i + 1 === step ? 'is-now' : i + 1 < step ? 'is-done' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
                <span><ShellIcon name={icon} size={18} /></span>{label}
              </li>
            ))}
          </ol>
        </div>
        <SearchBar initialQuery={query} busy={searching} placeholder="Search any topic, for example CI/CD pipeline" onSearch={runSearch} onClear={clearSearch} />
        {searchError && <p className="vf-rp-error" role="alert">{searchError}</p>}
      </section>

      {searching && !results && (
        <ul className="vf-sh-grid" aria-hidden="true">
          {Array.from({ length: 4 }, (_, i) => <li key={i} className="vf-sh-card vf-sh-card--skel"><div /><span /><span /></li>)}
        </ul>
      )}

      {results && results.length === 0 && !searching && (
        <div className="vf-sh-none">
          <div className="vf-lib-state-ic"><ShellIcon name="search" size={28} /></div>
          <p>No videos found for “{query}”. Try different words.</p>
        </div>
      )}

      {shown && shown.length > 0 && (
        <section className="vf-lib-group vf-sh-results" aria-labelledby="vf-sh-res-h">
          <h2 id="vf-sh-res-h" className="vf-lib-gh">
            {results ? <>Videos for “{query}”</> : 'Start with one of these'}
            {results && <span>{results.length}</span>}
          </h2>
          <ul className="vf-sh-grid" aria-label={results ? 'Search results' : 'Suggested videos'}>
            {shown.map(videoCard)}
          </ul>
        </section>
      )}

      {status === 'ready' && picked.length > 0 && (
        <section className="vf-lib-group" aria-labelledby="vf-sh-picked-h">
          <h2 id="vf-sh-picked-h" className="vf-lib-gh">Carry on with a video<span>{picked.length}</span></h2>
          <ul className="vf-sh-picked">
            {picked.map((set) => (
              <li key={set.set_id}>
                <Link to={`/shorts/${set.set_id}`} className="vf-sh-pick" aria-label={`Open the moments of ${set.title || 'this video'}`}>
                  <span className="vf-sh-pick-img">
                    {thumbUrl(set.video_id) && <img src={thumbUrl(set.video_id)} alt="" loading="lazy" />}
                    <span className={`vf-sh-pick-n${set.status === 'picking' ? ' is-busy' : ''}`}>
                      {set.status === 'picking' ? 'Finding…' : `${set.moment_count} moment${set.moment_count === 1 ? '' : 's'}`}
                    </span>
                  </span>
                  <span className="vf-sh-pick-t">{set.title || 'Untitled video'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {status === 'error' && (
        <div className="vf-lib-state" role="alert">
          <h2>We couldn’t load your shorts</h2>
          <p>Check your connection and try again.</p>
          <button type="button" className="vf-lib-new" onClick={() => load()}><ShellIcon name="retry" size={18} />Try again</button>
        </div>
      )}

      {/* 2. My shorts */}
      {status !== 'error' && (
        <section className="vf-lib-group" aria-labelledby="vf-rp-mine-h">
          <h2 id="vf-rp-mine-h" className="vf-lib-gh">My shorts{status === 'ready' && <span>{reels.filter((r) => r.status !== 'rendering').length}</span>}</h2>
          {deleteError && <p className="vf-rp-error" role="alert">{deleteError}</p>}
          {status === 'loading' && (
            <ul className="vf-rp-grid" aria-hidden="true">
              {Array.from({ length: 4 }, (_, i) => <li key={i} className="vf-rp-reel vf-rp-reel--skel" />)}
            </ul>
          )}
          {status === 'ready' && reels.length === 0 && (
            <div className="vf-sh-blank">
              <div className="vf-sh-ghosts" aria-hidden="true"><i /><i><ShellIcon name="play" size={18} /></i><i /></div>
              <p>Your shorts will appear here.</p>
            </div>
          )}
          {status === 'ready' && reels.length > 0 && (
            <ul className="vf-rp-grid">
              {reels.map((reel) => {
                const key = reelKey(reel);
                return (
                  reel.status === 'rendering' ? (
                    <li key={key} className="vf-rp-reel vf-rp-reel--making">
                      <div className="vf-rp-play" role="status">
                        {thumbUrl(reel.video_id) && <img src={thumbUrl(reel.video_id)} alt="" loading="lazy" />}
                        <span className="vf-rp-shade" />
                        <span className="vf-rp-playic"><span className="vf-sr-spin" aria-hidden="true" /></span>
                        <span className="vf-rp-cap">
                          <b>{reel.title || reel.source_title}</b>
                          <small>Being made…</small>
                        </span>
                      </div>
                    </li>
                  ) : (
                  <li key={key} className="vf-rp-reel">
                    <button type="button" className="vf-rp-play" onClick={() => openReel(reel)} aria-label={`Play ${reel.title}`}>
                      {thumbUrl(reel.video_id) && <img src={thumbUrl(reel.video_id)} alt="" loading="lazy" />}
                      <span className="vf-rp-shade" />
                      <span className="vf-rp-playic"><ShellIcon name="play" size={20} /></span>
                      <span className="vf-rp-dur">{clock(reel.duration_seconds)}</span>
                      <span className="vf-rp-cap">
                        <b>{reel.title || reel.source_title}</b>
                        <small>{reel.title && reel.source_title ? `${reel.source_title} · ` : ''}{reel.audio_mode === 'voiceover' ? 'AI narrator · ' : ''}{timeAgo(reel.created_at)}</small>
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
                  )
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* 3. From a summary I already have */}
      {status === 'ready' && sources.length > 0 && (
        <section className="vf-lib-group" aria-labelledby="vf-rp-src-h">
          <h2 id="vf-rp-src-h" className="vf-lib-gh">Make shorts from a summary<span>{sources.length}</span></h2>
          {sourceError && <p className="vf-rp-error" role="alert">{sourceError}</p>}
          <ul className="vf-lib-grid">
            {sources.map((source) => {
              const thumbs = source.video_ids.map(thumbUrl).filter(Boolean).slice(0, 3);
              return (
                <li key={source.job_id} className="vf-lib-card">
                  <Link className="vf-lib-open" to={`/shorts/${source.job_id}`} aria-label={`Make shorts from ${source.title}`}>
                    <div className="vf-lib-media">
                      {thumbs.length ? (
                        <div className={`vf-lib-thumbs vf-lib-thumbs--${thumbs.length}`} aria-hidden="true">
                          {thumbs.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
                        </div>
                      ) : (
                        <div className="vf-lib-ph vf-lib-ph--watch" aria-hidden="true"><ShellIcon name="reel" size={34} /></div>
                      )}
                      <span className="vf-lib-tag vf-lib-tag--watch">Make shorts</span>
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
