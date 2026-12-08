import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { fetchVideos } from './youtubeApi.js';
import './keyword-search.css';
import { fetchTranscript, searchKeywordInTranscript } from './youtubeTranscript.mjs';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import { CONNECTION_ERROR, extractErrorMessage, userSafe } from './utils/apiError.js';
import { keywordInputProblem, keywordsFromInput } from './utils/keywordInput.js';
import './VideoCard.css';
import RightsBadge from './components/rights/RightsBadge.jsx';
import MultiSelectBar from './components/merge/MultiSelectBar.jsx';
import { capSources, getSourceLimit, sourceLimitMessage, toggleSource, useSourceLimit } from './utils/sourceSelection.js';
import { useToast } from './context/ToastContext.jsx';
import PageGuide from './components/ui/PageGuide.jsx';
import RecentWork from './components/ui/RecentWork.jsx';
import KeywordIdeas from './components/ui/KeywordIdeas.jsx';

// Standard helper for resilient video ID extraction
const getVideoId = (video) =>
  video?.id?.videoId || video?.id || (typeof video === 'string' ? video : '');

/**
 * A short summary of one video's transcript. Throws on failure, so a failure is
 * never kept as if it were the summary; resolves to null when aborted.
 */
export const fetchVideoSummary = async (transcriptText, signal, videoId) => {
  let response;
  try {
    response = await authenticatedFetch(`${API_BASE_URL}/api/v1/transcript/summarize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // With the id the server rebuilds sentences from the timed captions.
      body: JSON.stringify({ text: transcriptText, videoId }),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') return null;
    throw new Error(CONNECTION_ERROR);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const fallback = 'The summary could not be created. Please try again.';
    // A 4xx detail is written for users; a 5xx body is server internals.
    throw new Error(response.status >= 500 ? fallback : extractErrorMessage(data, fallback));
  }
  return data.summary || 'No summary available.';
};

// Safe timestamp formatter preventing RangeError on NaN/invalid values
const formatMatchTime = (seconds) => {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '00:00:00';
  return new Date(s * 1000).toISOString().slice(11, 19);
};

// How many videos to fetch transcripts for at once.
const TRANSCRIPT_CONCURRENCY = 4;
const selectedKeywordsFromInput = (value = '') => keywordsFromInput(value);

export const buildKeywordMergeRequest = (videoIds, durationMinutes, term) => {
  const normalizedTerm = (term || '').trim();
  return {
    video_ids: videoIds,
    target_duration_minutes: durationMinutes,
    generate_audio: false,
    generate_video: true,
    style: 'educational',
    summary_scope: 'keyword',
    source_scope: videoIds.length === 1 ? 'single' : 'multi',
    origin: 'keyword',
    summary_query: normalizedTerm || undefined,
    selected_keywords: selectedKeywordsFromInput(normalizedTerm),
  };
};

// Keyword searches are offered as keyword cards; this row is the summaries made from them.
const RECENT_TYPES = ['merge'];

const SearchByKeywordsPage = () => {
  const maxSources = useSourceLimit('keyword');
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState([]);
  const [expandedSummaries, setExpandedSummaries] = useState({});
  const [summaryLoading, setSummaryLoading] = useState({});
  const [summaryErrors, setSummaryErrors] = useState({});
  const [selectedVideos, setSelectedVideos] = useState(() => {
    try {
      const saved = sessionStorage.getItem('keywordSelectedVideos');
      return saved ? capSources(JSON.parse(saved), getSourceLimit('keyword')) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      sessionStorage.setItem('keywordSelectedVideos', JSON.stringify(selectedVideos));
    } catch {}
  }, [selectedVideos]);
  const [loading, setLoading] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [searchProgress, setSearchProgress] = useState({ done: 0, total: 0 });
  const [hasSearched, setHasSearched] = useState(false);
  const [lastSearchedTerm, setLastSearchedTerm] = useState('');
  const [searchStats, setSearchStats] = useState({ scanned: 0, searchable: 0, skipped: 0, unchecked: 0, matched: 0 });
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { query: urlQuery } = useParams();
  const location = useLocation();
  // When navigated from history (state.fromHistory=true), just pre-fill — don't auto-scan
  const fromHistory = location.state?.fromHistory === true;
  // Guards against overlapping runSearch calls
  const searchAbortControllerRef = useRef(null);
  const summaryAbortControllersRef = useRef({});

  useEffect(() => {
    if (urlQuery) {
      const decoded = decodeURIComponent(urlQuery);
      setKeyword(decoded);
      // Will trigger search via the auto-run effect below (unless from history)
      return;
    }
    const savedKeyword = sessionStorage.getItem('keyword');
    const savedResults = sessionStorage.getItem('results');
    if (savedKeyword && savedResults) {
      setKeyword(savedKeyword);
      setResults(JSON.parse(savedResults));
    }
  }, [urlQuery]);

  // Auto-run search when navigated via URL param (NOT from history — history just pre-fills)
  useEffect(() => {
    if (urlQuery && !fromHistory) {
      const decoded = decodeURIComponent(urlQuery);
      if (decoded.trim()) {
        runSearch(decoded);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlQuery, fromHistory]);

  const runSearch = useCallback(async (searchTerm) => {
    const term = (searchTerm || keyword).trim();
    if (!term) return;
    const problem = keywordInputProblem(term);
    if (problem) {
      setErrorMsg(problem);
      return;
    }
    
    if (searchAbortControllerRef.current) {
      searchAbortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    searchAbortControllerRef.current = abortController;
    const { signal } = abortController;

    setResults([]);
    setSelectedVideos([]);
    sessionStorage.removeItem('keywordSelectedVideos');
    setExpandedSummaries({});
    setSummaryLoading({});
    setErrorMsg('');
    setLoading(true);
    setHasSearched(false);
    setLastSearchedTerm(term);
    setSearchStats({ scanned: 0, searchable: 0, skipped: 0, unchecked: 0, matched: 0 });

    try {
      const videos = await fetchVideos(term, { maxResults: 10, includeRights: true });
      if (signal.aborted) return;
      if (!videos || videos.length === 0) {
        setErrorMsg(`No YouTube videos found for "${term}".`);
        setLoading(false);
        setHasSearched(true);
        return;
      }
      setSearchProgress({ done: 0, total: videos.length });

      const collected = [];
      let nextIndex = 0;
      let criticalError = null;

      const worker = async () => {
        while (nextIndex < videos.length) {
          if (signal.aborted || criticalError) return;
          const video = videos[nextIndex++];
          const vidId = getVideoId(video);

          let isSearchable = false;
          let isMatch = false;
          let isUnchecked = false;

          try {
            if (!vidId) continue; // still counted below, so progress reaches the total
            // Live keyword discovery uses fast English native subtitles path (fastSearch: true)
            const transcript = await fetchTranscript(vidId, { signal, allowWhisper: false, fastSearch: true });
            if (signal.aborted || criticalError) return;
            if (transcript && transcript.length > 0) {
              isSearchable = true;
              const keywordMatches = searchKeywordInTranscript(transcript, term);
              if (keywordMatches.length > 0) {
                isMatch = true;
                // Keep transcript for summarization in memory, but omit it from storage
                const match = { video, matches: keywordMatches, transcript, summary: null };
                collected.push(match);
                // Progressive streaming rendering: add immediately to results
                setResults((prev) => {
                  if (prev.some(p => getVideoId(p.video) === vidId)) return prev;
                  return [...prev, match];
                });
              }
            }
          } catch (err) {
            if (err.name !== 'AbortError') {
              if (err.status === 401 || err.isNetworkError) {
                criticalError = userSafe(err.message, CONNECTION_ERROR);
                setErrorMsg(criticalError);
                abortController.abort();
                return;
              }
              // YouTube or the server failed: the video may have captions, so it is not "skipped".
              isUnchecked = Boolean(err.status);
              console.warn(`[Search] Transcript not checked for ${vidId}:`, err.message || err);
            }
          } finally {
            if (!signal.aborted && !criticalError) {
              setSearchProgress((prev) => ({ ...prev, done: prev.done + 1 }));
              setSearchStats((prev) => ({
                ...prev,
                scanned: prev.scanned + 1,
                searchable: prev.searchable + (isSearchable ? 1 : 0),
                skipped: prev.skipped + (isSearchable || isUnchecked ? 0 : 1),
                unchecked: (prev.unchecked || 0) + (isUnchecked ? 1 : 0),
                matched: prev.matched + (isMatch ? 1 : 0),
              }));
            }
          }
        }
      };

      const workerCount = Math.min(TRANSCRIPT_CONCURRENCY, videos.length);
      await Promise.all(Array.from({ length: workerCount }, worker));

      if (signal.aborted || criticalError) return;
      setHasSearched(true);

      sessionStorage.setItem('keyword', term);
      // Strip out the heavy transcript array before storing in sessionStorage
      const storageSafe = collected.map(item => ({ ...item, transcript: undefined }));
      try {
        sessionStorage.setItem('results', JSON.stringify(storageSafe));
      } catch (e) {
        console.warn('Could not store results in sessionStorage (QuotaExceeded?)');
      }

      const username = JSON.parse(localStorage.getItem('user'))?.username;
      if (username) {
        await authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username,
            type: 'search',
            origin: 'keyword',
            query: term,
            // The top match gives the search its card image in the Library.
            videoIds: collected[0] && getVideoId(collected[0].video) ? [getVideoId(collected[0].video)] : undefined,
            timestamp: new Date().toISOString(),
          }),
        });
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Search error:', err);
        setErrorMsg(userSafe(err.message, 'Search failed. Please try again.'));
      }
    } finally {
      if (searchAbortControllerRef.current === abortController) {
        setLoading(false);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearch = () => runSearch(keyword);

  const clearSearch = () => {
    setKeyword('');
    setResults([]);
    setSelectedVideos([]);
    setHasSearched(false);
    setErrorMsg('');
    ['keywordSelectedVideos', 'keyword', 'results'].forEach((key) => sessionStorage.removeItem(key));
  };

  const toggleSelect = (videoId) => {
    const { selection, blocked } = toggleSource(selectedVideos, videoId, maxSources);
    if (blocked) showToast(sourceLimitMessage(maxSources), 'info');
    else setSelectedVideos(selection);
  };

  const toggleSummary = async (index) => {
    const willExpand = !expandedSummaries[index];
    setExpandedSummaries((prev) => ({ ...prev, [index]: willExpand }));
    if (!willExpand) {
      // Abort if hiding while loading
      if (summaryAbortControllersRef.current[index]) {
        summaryAbortControllersRef.current[index].abort();
        delete summaryAbortControllersRef.current[index];
      }
      return;
    }

    loadSummary(index);
  };

  const loadSummary = async (index) => {
    const result = results[index];
    if (!result || result.summary || summaryLoading[index]) return;
    const videoId = getVideoId(result.video);

    setSummaryErrors((prev) => ({ ...prev, [index]: null }));
    setSummaryLoading((prev) => ({ ...prev, [index]: true }));
    const abortController = new AbortController();
    summaryAbortControllersRef.current[index] = abortController;

    try {
      // If we don't have the transcript in memory (e.g. from sessionStorage), fetch it again
      let transcriptText = '';
      if (result.transcript) {
        transcriptText = result.transcript.map((e) => e.text).join(' ');
      } else {
        const transcript = await fetchTranscript(videoId, { signal: abortController.signal, allowWhisper: false });
        transcriptText = transcript.map((e) => e.text).join(' ');
      }
      
      const summary = await fetchVideoSummary(transcriptText, abortController.signal, videoId);
      if (summary === null) return; // aborted
      
      setResults((prev) => {
        // Map by videoId to prevent race conditions when search results change
        const next = prev.map((r) => {
          const rVid = getVideoId(r.video);
          return rVid === videoId ? { ...r, summary } : r;
        });
        const storageSafe = next.map(item => ({ ...item, transcript: undefined }));
        try {
          sessionStorage.setItem('results', JSON.stringify(storageSafe));
        } catch(e) {}
        return next;
      });
    } catch(err) {
      if (err.name !== 'AbortError') {
        console.error('Video summary failed:', err);
        setSummaryErrors((prev) => ({ ...prev, [index]: userSafe(err.message, 'The summary could not be created. Please try again.') }));
      }
    } finally {
      setSummaryLoading((prev) => ({ ...prev, [index]: false }));
      delete summaryAbortControllersRef.current[index];
    }
  };


  const handleMerge = async (durationMinutes) => {
    if (selectedVideos.length < 1) {
      setErrorMsg('Please select at least 1 video to summarize.');
      return;
    }
    
    setErrorMsg('');
    setLoading(true);
    setIsMerging(true);
    try {
      const term = keyword.trim();
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildKeywordMergeRequest(selectedVideos, durationMinutes, term)),
      });
      
      const data = await res.json();
      if (res.ok && data.job_id) {
        // The search has done its job; the page opens fresh next time.
        ['keywordSelectedVideos', 'keyword', 'results'].forEach((key) => sessionStorage.removeItem(key));
        navigate(`/merged-player/${data.job_id}`, {
          state: { query: term }
        });
      } else {
        setErrorMsg(extractErrorMessage(data, "We couldn't start your summary. Please try again."));
      }
    } catch (e) {
      console.error('Merge request error:', e);
      setErrorMsg(CONNECTION_ERROR);
    } finally {
      setLoading(false);
      setIsMerging(false);
    }
  };



  return (
    <div style={styles.page}>
      <div style={styles.bgGrid} />
      <div style={styles.bgGlow} />

      <div style={styles.container}>
        {/* Hero: the search box comes first; how it works is one line beneath it. */}
        <motion.header
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="vf-kw-hero"
        >
          <span className="vf-kw-pill"><b />Transcript keyword search</span>
          <h1>Search inside videos</h1>
          <p className="vf-kw-sub">
            Find the exact moments a keyword is spoken, then summarize just those parts.
          </p>

          <div className="vf-kw-search">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              aria-label="Keyword to find in transcripts"
              placeholder="Try searching 'Support Vector Machine'..."
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
            />
            {keyword && !loading && (
              <button type="button" className="vf-kw-x" aria-label="Clear keyword" onClick={clearSearch}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            )}
            <button type="button" className="vf-kw-go" onClick={handleSearch} disabled={loading}>
              {loading ? <span style={styles.spinner} /> : 'Search'}
            </button>
          </div>

          <div className="vf-kw-info">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" />
            </svg>
            <span>
              Scans the subtitles of the top 10 YouTube results for your <b>keyword</b>. More than one
              topic? Put a comma between them: <b>ci, cd</b>. Looking for a show or a person? Use title search.
            </span>
            <button type="button" onClick={() => navigate('/search-by-title')}>Search by title →</button>
          </div>

        </motion.header>

        {/* Error Banner */}
        {errorMsg && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            style={{
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              borderRadius: '14px',
              padding: '12px 18px',
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ fontSize: '18px' }}>⚠️</span>
              <span style={{ fontSize: '13.5px', color: '#fca5a5', fontWeight: 500 }}>{errorMsg}</span>
            </div>
            <button
              onClick={() => setErrorMsg('')}
              style={{
                background: 'none',
                border: 'none',
                color: 'rgba(255, 255, 255, 0.6)',
                cursor: 'pointer',
                fontSize: '14px',
                padding: '4px',
              }}
            >
              ✕
            </button>
          </motion.div>
        )}

        {/* Loading */}
        {loading && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            style={styles.loadingWrap}
          >
            <motion.div
              animate={{ rotate: 360 }}
              transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
              style={styles.loadingSpinner}
            />
            <span style={styles.loadingText}>
              {searchProgress.total > 0
                ? `Scanning transcripts... ${searchProgress.done}/${searchProgress.total} videos`
                : 'Scanning top 10 YouTube results...'}
            </span>
          </motion.div>
        )}

        {/* Matches alone hide how many videos were never checked. */}
        {!loading && hasSearched && results.length > 0 && searchStats.scanned > 0 && (
          <p style={{ color: 'rgba(255, 255, 255, 0.65)', fontSize: '14px', lineHeight: 1.6, margin: '0 0 16px' }}>
            Found in {results.length} of {searchStats.scanned} videos.
            {searchStats.skipped > 0 && ` ${searchStats.skipped} had no English captions.`}
            {searchStats.unchecked > 0 && ` ${searchStats.unchecked} couldn't be checked because YouTube didn't answer; try again in a minute.`}
          </p>
        )}

        {/* Results — same vc-* card design language as Search & Discover */}
        {results.map((result, index) => {
          const videoId = getVideoId(result.video);
          const title = result.video.snippet?.title || '';
          const channel = result.video.snippet?.channelTitle || '';
          const thumb = result.video.snippet?.thumbnails?.medium?.url || result.video.snippet?.thumbnails?.default?.url;
          const isSelected = selectedVideos.includes(videoId);

          return (
            <motion.div
              key={videoId}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: 0.1 + index * 0.06 }}
              className={`vc-card kw-card ${isSelected ? 'vc-card--selected' : ''}`}
            >
              <div className="kw-card-main">
                <div className="kw-card-thumb" style={{ position: 'relative' }}>
                  <img src={thumb} alt={title} />
                  {result.video?.rights?.verified_metadata && (
                    <span style={{
                      position: 'absolute',
                      top: '6px',
                      left: '6px',
                      padding: '2px 6px',
                      borderRadius: '4px',
                      fontSize: '10px',
                      fontWeight: 600,
                      background: result.video?.rights?.youtube_license === 'creativeCommon' ? 'rgba(30, 64, 175, 0.9)' : 'rgba(31, 41, 55, 0.85)',
                      color: result.video?.rights?.youtube_license === 'creativeCommon' ? '#93c5fd' : '#9ca3af',
                      border: result.video?.rights?.youtube_license === 'creativeCommon' ? '1px solid rgba(96, 165, 250, 0.4)' : '1px solid rgba(75, 85, 99, 0.4)',
                      backdropFilter: 'blur(4px)',
                      zIndex: 2,
                    }}>
                      {result.video?.rights?.youtube_license === 'creativeCommon' ? '⚖️ CC BY' : 'Standard'}
                    </span>
                  )}
                </div>
                <div className="vc-body kw-card-content">
                  <div className="kw-card-headrow">
                    <h3 className="vc-title" style={{ WebkitLineClamp: 1 }}>{title}</h3>
                    <span className="kw-match-badge">
                      {result.matches.length} match{result.matches.length !== 1 ? 'es' : ''}
                    </span>
                  </div>
                  {channel && <p className="vc-channel">{channel}</p>}
                  <div style={{ margin: '4px 0 6px 0' }}>
                    <RightsBadge rights={result.video?.rights} />
                  </div>

                  <div className="kw-matches-list">
                    {result.matches.slice(0, 5).map((m, i) => (
                      <a
                        key={i}
                        href={`https://www.youtube.com/watch?v=${videoId}&t=${Math.max(0, Math.floor(Number(m.timestamp) || 0))}s`}
                        target="_blank"
                        rel="noreferrer"
                        className="kw-match-link"
                        onClick={() => {
                          const username = JSON.parse(localStorage.getItem('user'))?.username;
                          if (username) {
                            authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                username,
                                type: 'watch',
                                videoId,
                                title,
                                timestamp: new Date().toISOString(),
                              }),
                            });
                          }
                        }}
                      >
                        <span className="kw-match-time">
                          {formatMatchTime(m.timestamp)}
                        </span>
                        <span className="kw-match-text">{m.contextText || m.text}</span>
                      </a>
                    ))}
                  </div>
                </div>
              </div>

              {/* Footer — identical vc-* buttons to Search & Discover */}
              <div className="vc-footer">
                <button
                  className={`vc-select-btn ${isSelected ? 'vc-select-btn--active' : ''}`}
                  onClick={() => toggleSelect(videoId)}
                >
                  {isSelected ? (
                    <>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                      Selected
                    </>
                  ) : (
                    <>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
                      Add to summary
                    </>
                  )}
                </button>

                <div className="vc-actions">
                  <button
                    className="vc-btn vc-btn--primary"
                    onClick={() => navigate(`/video-player/${encodeURIComponent(videoId)}`, { state: { video: result.video, videosList: results.map((r) => r.video) } })}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                    Watch
                  </button>
                  <a
                    href={`https://www.youtube.com/watch?v=${videoId}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="vc-btn vc-btn--ghost"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.54 3.5 12 3.5 12 3.5s-7.54 0-9.38.55A3.02 3.02 0 0 0 .5 6.19C0 8.04 0 12 0 12s0 3.96.5 5.81a3.02 3.02 0 0 0 2.12 2.14C4.46 20.5 12 20.5 12 20.5s7.54 0 9.38-.55a3.02 3.02 0 0 0 2.12-2.14C24 15.96 24 12 24 12s0-3.96-.5-5.81zM9.75 15.02V8.98L15.5 12l-5.75 3.02z"/>
                    </svg>
                    YouTube
                  </a>
                </div>

                <button onClick={() => toggleSummary(index)} className="kw-summary-toggle" disabled={summaryLoading[index]}>
                  {summaryLoading[index] ? (
                    <span className="kw-summary-spinner" />
                  ) : (
                    expandedSummaries[index] ? 'Hide Summary' : 'Show Summary'
                  )}
                  {!summaryLoading[index] && (
                    <svg
                      width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                      style={{ transform: expandedSummaries[index] ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }}
                    >
                      <polyline points="6 9 12 15 18 9"/>
                    </svg>
                  )}
                </button>
              </div>

              {/* Summary */}
              {expandedSummaries[index] && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  className="kw-summary-wrap"
                >
                  <p className="kw-summary-text" role={summaryErrors[index] ? 'alert' : undefined}>
                    {summaryLoading[index]
                      ? 'Generating summary…'
                      : summaryErrors[index] || result.summary || 'No summary available.'}
                  </p>
                  {summaryErrors[index] && !summaryLoading[index] && (
                    <button type="button" className="kw-summary-toggle" onClick={() => loadSummary(index)}>
                      Try again
                    </button>
                  )}
                </motion.div>
              )}
            </motion.div>
          );
        })}

        
        {/* Using MultiSelectBar instead of custom bottom bar */}
        <MultiSelectBar
          sourceScope="keyword"
          selectedVideos={results
            .filter((r) => selectedVideos.includes(getVideoId(r.video)))
            .map((r) => {
              const vidId = getVideoId(r.video);
              return {
                id: vidId,
                title: r.video.snippet?.title || '',
                thumbnail:
                  r.video.snippet?.thumbnails?.medium?.url ||
                  r.video.snippet?.thumbnails?.default?.url ||
                  '',
                durationSeconds: r.video.duration_seconds,
              };
            })}
          onRemove={(id) => setSelectedVideos((prev) => prev.filter((vid) => vid !== id))}
          onClear={() => setSelectedVideos([])}
          onMerge={handleMerge}
          isLoading={isMerging}
          keywords={selectedKeywordsFromInput(keyword)}
        />


        {/* Empty state after search */}
        {!loading && hasSearched && results.length === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            style={{
              textAlign: 'center',
              padding: '48px 20px',
              background: 'rgba(255, 255, 255, 0.02)',
              border: '1px solid rgba(255, 255, 255, 0.06)',
              borderRadius: '16px',
              maxWidth: '680px',
              margin: '20px auto 40px',
            }}
          >
            <div
              style={{
                width: '48px',
                height: '48px',
                borderRadius: '12px',
                background: 'rgba(245, 158, 11, 0.12)',
                border: '1px solid rgba(245, 158, 11, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 16px',
              }}
            >
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="2">
                <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
            </div>
            <h3 style={{ color: '#fff', fontSize: '18px', fontWeight: 600, margin: '0 0 8px' }}>
              {searchStats.searchable === 0 && searchStats.unchecked > 0
                ? "YouTube didn't answer, so nothing was checked"
                : 'No matches found in spoken captions'}
            </h3>
            <p style={{ color: 'rgba(255, 255, 255, 0.65)', fontSize: '14px', lineHeight: 1.6, margin: '0 0 12px' }}>
              Scanned top {searchStats.scanned || 10} YouTube results
              {searchStats.searchable > 0 && ` (${searchStats.searchable} with English captions, ${searchStats.skipped} skipped without English captions)`}.
              {searchStats.unchecked > 0 && ` ${searchStats.unchecked} couldn't be checked because YouTube didn't answer; try again in a minute.`}
              {searchStats.searchable > 0 && (
                <>
                  <br />
                  The exact words for <strong style={{ color: '#93c5fd' }}>"{lastSearchedTerm}"</strong> were not spoken in the videos we could check.
                </>
              )}
            </p>
            {searchStats.searchable > 0 && <p style={{ color: 'rgba(255, 255, 255, 0.6)', fontSize: '13px', margin: 0 }}>
              Tip: Try searching for individual concepts (e.g. <em>linear regression</em> or <em>logistic regression</em>) or check if the videos have captions enabled.
            </p>}
          </motion.div>
        )}

        {/* Initial landing empty state */}
        {!loading && !hasSearched && results.length === 0 && (
          <>
            <KeywordIdeas onPick={(kw) => { setKeyword(kw); runSearch(kw); }} />
            <RecentWork
              title="Your keyword summaries"
              types={RECENT_TYPES}
              origin="keyword"
              fallback={
                <PageGuide
                  id="keyword"
                  steps={[
                    { icon: 'tag', title: 'Enter a keyword', text: 'Type a concept, term or phrase, for example “Support Vector Machine”.' },
                    { icon: 'play', title: 'Jump to the moment', text: 'We scan the subtitles of the top 10 results and show where it is spoken.' },
                    { icon: 'film', title: 'Summarize those parts', text: 'Select the videos you want and get one summary of just those moments.' },
                  ]}
                  outcome="a summary built from the parts of each video that actually cover your keyword."
                />
              }
            />
          </>
        )}
      </div>

      <style>{`
        .kw-card { max-width: 100%; }
        .kw-card-main {
          display: flex;
          gap: 16px;
          padding: 14px 16px 0;
        }
        .kw-card-thumb {
          position: relative;
          width: 220px;
          flex-shrink: 0;
          border-radius: 10px;
          overflow: hidden;
          aspect-ratio: 16 / 9;
        }
        .kw-card-thumb img {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
        .kw-card-content { flex: 1; min-width: 0; padding: 0; }
        .kw-card-headrow {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
        }
        .kw-match-badge {
          flex-shrink: 0;
          font-size: 11px;
          font-weight: 700;
          padding: 3px 9px;
          border-radius: 9999px;
          white-space: nowrap;
          background: rgba(139,92,246,0.12);
          border: 1px solid rgba(139,92,246,0.25);
          color: #c084fc;
        }
        .kw-matches-list {
          margin-top: 10px;
          display: flex;
          flex-direction: column;
          gap: 6px;
          max-height: 140px;
          overflow-y: auto;
          padding-right: 4px;
        }
        .kw-match-link {
          display: flex;
          gap: 10px;
          padding: 7px 9px;
          border-radius: 8px;
          background: rgba(255,255,255,0.03);
          text-decoration: none;
          transition: background 0.15s;
          align-items: flex-start;
        }
        .kw-match-link:hover { background: rgba(71,139,224,0.08); }
        .kw-match-time {
          font-size: 11.5px;
          font-weight: 600;
          color: #478BE0;
          font-family: monospace;
          white-space: nowrap;
          min-width: 60px;
          padding-top: 1px;
        }
        .kw-match-text {
          font-size: 12.5px;
          color: rgba(255,255,255,0.6);
          line-height: 1.4;
        }
        .kw-summary-toggle {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          padding: 8px 12px;
          background: rgba(255,255,255,0.04);
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 10px;
          color: rgba(255,255,255,0.6);
          font-size: 12px;
          font-weight: 500;
          cursor: pointer;
          font-family: inherit;
          transition: all 0.2s;
          width: 100%;
        }
        .kw-summary-toggle:hover { background: rgba(255,255,255,0.07); color: #fff; }
        .kw-summary-toggle:disabled { cursor: not-allowed; opacity: 0.8; }
        .kw-summary-spinner {
          display: inline-block;
          width: 13px;
          height: 13px;
          border: 2px solid rgba(255,255,255,0.25);
          border-top-color: #fff;
          border-radius: 50%;
          animation: kw-spin 0.65s linear infinite;
        }
        @keyframes kw-spin { to { transform: rotate(360deg); } }
        .kw-summary-wrap {
          margin: 0 16px 16px;
          padding: 14px 16px;
          background: rgba(71,139,224,0.05);
          border: 1px solid rgba(71,139,224,0.1);
          border-radius: 10px;
        }
        .kw-summary-text {
          font-size: 13.5px;
          line-height: 1.6;
          color: rgba(255,255,255,0.6);
          margin: 0;
          font-style: italic;
        }
        @media (max-width: 640px) {
          .kw-card-main { flex-direction: column; }
          .kw-card-thumb { width: 100%; }
        }
      `}</style>
    </div>
  );
};

const styles = {
  page: {
    background: '#000212',
    minHeight: '100vh',
    position: 'relative',
    overflow: 'hidden',
  },
  bgGrid: {
    position: 'absolute',
    inset: 0,
    backgroundImage: 'linear-gradient(rgba(255,255,255,0.02) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.02) 1px, transparent 1px)',
    backgroundSize: '60px 60px',
    mask: 'radial-gradient(ellipse at 50% 0%, black 0%, transparent 70%)',
    WebkitMask: 'radial-gradient(ellipse at 50% 0%, black 0%, transparent 70%)',
    pointerEvents: 'none',
  },
  bgGlow: {
    position: 'absolute',
    top: '-20%',
    left: '50%',
    transform: 'translateX(-50%)',
    width: '800px',
    height: '400px',
    background: 'radial-gradient(ellipse, rgba(71,139,224,0.08) 0%, transparent 70%)',
    pointerEvents: 'none',
  },
  container: {
    position: 'relative',
    zIndex: 1,
    maxWidth: '1240px',
    margin: '0 auto',
    padding: 'var(--page-top, 100px) var(--page-gutter, 32px) 60px',
  },
  header: {
    textAlign: 'center',
    marginBottom: '32px',
  },
  iconWrap: {
    width: '56px',
    height: '56px',
    borderRadius: '16px',
    background: 'rgba(71,139,224,0.1)',
    border: '1px solid rgba(71,139,224,0.15)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    margin: '0 auto 16px',
  },
  title: {
    fontSize: '32px',
    fontWeight: 700,
    color: '#fff',
    margin: '0 0 8px',
    letterSpacing: '-0.02em',
  },
  subtitle: {
    fontSize: '15px',
    color: 'rgba(255,255,255,0.6)',
    margin: 0,
  },
  searchCard: {
    background: 'rgba(17,24,39,0.5)',
    border: '1px solid rgba(255,255,255,0.06)',
    borderRadius: '16px',
    padding: '20px',
    marginBottom: '24px',
  },
  inputRow: {
    display: 'flex',
    gap: '12px',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  inputWrap: {
    flex: 1,
    minWidth: '250px',
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
  },
  inputIcon: {
    position: 'absolute',
    left: '14px',
    color: 'rgba(255,255,255,0.6)',
    pointerEvents: 'none',
  },
  input: {
    width: '100%',
    padding: '12px 14px 12px 42px',
    background: 'rgba(255,255,255,0.04)',
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: '12px',
    color: '#fff',
    fontSize: '14px',
    outline: 'none',
    fontFamily: 'inherit',
    transition: 'border-color 0.2s',
    boxSizing: 'border-box',
  },
  searchBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '12px 28px',
    background: 'linear-gradient(135deg, #478BE0, #2F61A0)',
    color: '#fff',
    border: 'none',
    borderRadius: '12px',
    fontSize: '14px',
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
    whiteSpace: 'nowrap',
    boxShadow: '0 2px 10px rgba(71,139,224,0.25)',
    transition: 'all 0.2s',
  },
  spinner: {
    display: 'inline-block',
    width: '18px',
    height: '18px',
    border: '2px solid rgba(255,255,255,0.3)',
    borderTopColor: '#fff',
    borderRadius: '50%',
    animation: 'spin 0.6s linear infinite',
  },
  loadingWrap: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '12px',
    padding: '32px',
  },
  loadingSpinner: {
    width: '20px',
    height: '20px',
    border: '2px solid rgba(71,139,224,0.2)',
    borderTopColor: '#478BE0',
    borderRadius: '50%',
  },
  loadingText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: '14px',
  },
  bottomBar: {
    display: 'flex',
    justifyContent: 'center',
    marginTop: '8px',
    marginBottom: '8px',
  },
  primaryBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '13px 28px',
    background: 'linear-gradient(135deg, #478BE0, #2F61A0)',
    color: '#fff',
    border: 'none',
    borderRadius: '12px',
    fontSize: '14px',
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
    boxShadow: '0 2px 12px rgba(71,139,224,0.3)',
    transition: 'all 0.2s',
  },
  mergeBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '13px 28px',
    background: 'rgba(71,139,224,0.12)',
    border: '1px solid rgba(71,139,224,0.2)',
    color: '#478BE0',
    borderRadius: '12px',
    fontSize: '14px',
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
    transition: 'all 0.2s',
  },
  emptyState: {
    textAlign: 'center',
    padding: '60px 20px',
  },
  emptyText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: '14px',
    marginTop: '16px',
  },
};

export default SearchByKeywordsPage;
