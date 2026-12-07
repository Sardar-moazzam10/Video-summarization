import { useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import useSessionState from './utils/useSessionState.js';
import { motion } from 'framer-motion';
import { fetchTranscript } from './api.js';
import { fetchVideos } from './youtubeApi.js';
import PageGuide from './components/ui/PageGuide.jsx';
import RecentWork from './components/ui/RecentWork.jsx';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';

const watchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
const idOf = (v) => v?.id?.videoId || (typeof v?.id === 'string' ? v.id : '');

const RECENT_TYPES = ['transcript-view'];
// Caption fetches answer in a second or two; past this the server is
// transcribing the audio, which takes minutes.
const SLOW_FETCH_MS = 8000;

const TranscriptViewer = () => {
  const { videoId: urlVideoId } = useParams();
  // Kept for the tab: a fetched transcript and the search that led to it survive leaving the page.
  const [videoId, setVideoId] = useSessionState('transcript:videoId', '');
  const [transcript, setTranscript] = useSessionState('transcript:segments', []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const [mode, setMode] = useSessionState('transcript:mode', 'link');
  const [query, setQuery] = useSessionState('transcript:query', '');
  const [results, setResults] = useSessionState('transcript:results', null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [watching, setWatching] = useState(null);
  const [linkCopied, setLinkCopied] = useState('');
  const closeRef = useRef(null);
  const returnFocus = useRef(null);

  useEffect(() => {
    if (!watching) return undefined;
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') closeWatch(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [watching]);

  const openWatch = (v, trigger) => {
    returnFocus.current = trigger;
    setWatching(v);
  };
  const closeWatch = () => {
    setWatching(null);
    returnFocus.current?.focus?.();
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setSearchError('');
    setResults(null);
    try {
      const items = await fetchVideos(q);
      setResults(items.filter((v) => idOf(v)));
    } catch (err) {
      console.error('Transcript search error:', err);
      setSearchError(err.message || 'Search failed. Please try again.');
    } finally {
      setSearching(false);
    }
  };

  const copyLink = async (id) => {
    try {
      await navigator.clipboard.writeText(watchUrl(id));
      setLinkCopied(id);
      setTimeout(() => setLinkCopied(''), 2000);
    } catch (err) {
      console.error('Copy link failed:', err);
      setSearchError('Could not copy the link. Copy it from the video page instead.');
    }
  };

  const getTranscriptFor = (id) => {
    setWatching(null);
    setMode('link');
    setVideoId(id);
    doFetch(id);
  };

  useEffect(() => {
    if (urlVideoId) {
      const decoded = decodeURIComponent(urlVideoId);
      setVideoId(decoded);
      doFetch(decoded);
    }
  }, [urlVideoId]);

  const [slowFetch, setSlowFetch] = useState(false);
  useEffect(() => {
    if (!loading) {
      setSlowFetch(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlowFetch(true), SLOW_FETCH_MS);
    return () => clearTimeout(timer);
  }, [loading]);

  const doFetch = async (id) => {
    setError('');
    setTranscript([]);
    setLoading(true);

    if (!id.trim()) {
      setError('Please enter a valid video ID.');
      setLoading(false);
      return;
    }

    try {
      const response = await fetchTranscript(id);
      const data = Array.isArray(response) ? response : response?.transcript || [];

      if (Array.isArray(data) && data.length > 0) {
        // The server resolves a pasted link to the video's ID; files and the
        // Library are keyed by that, not by whatever was typed.
        const resolvedId = data[0]?.source_video_id || id.trim();
        setVideoId(resolvedId);
        setTranscript(data);

        const loggedInUser = JSON.parse(localStorage.getItem('user'))?.username;
        if (loggedInUser) {
          await authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              username: loggedInUser,
              type: 'transcript-view',
              videoId: resolvedId,
              title: (results || []).find((v) => idOf(v) === resolvedId)?.snippet?.title || undefined,
              timestamp: new Date().toISOString(),
            }),
          });
        }
      } else {
        setError('No transcript available.');
      }
    } catch (err) {
      console.error("Transcript fetch error:", err);
      setError(err.message || 'The transcript could not be loaded. Please try again.');
    }

    setLoading(false);
  };

  const handleFetchTranscript = () => doFetch(videoId);

  // A caption can carry its own line break; keep one entry per line.
  const lineText = (entry) => entry.text.replace(/\s+/g, ' ').trim();

  const copyTranscript = () => {
    const transcriptText = transcript.map(lineText).join('\n');
    navigator.clipboard.writeText(transcriptText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const downloadTranscript = () => {
    const transcriptText = transcript.map(lineText).join('\n');
    const blob = new Blob([transcriptText], { type: 'text/plain' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `transcript_${videoId}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadTranscriptWithTimestamps = () => {
    const transcriptText = transcript
      .map(entry => `${new Date(entry.start * 1000).toISOString().substr(11, 8)} - ${lineText(entry)}`)
      .join('\n');
    const blob = new Blob([transcriptText], { type: 'text/plain' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `transcript_with_timestamps_${videoId}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div style={styles.page}>
      {/* Background effects */}
      <div style={styles.bgGrid} />
      <div style={styles.bgGlow} />

      <div style={styles.container}>
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          style={styles.header}
        >
          <div style={styles.iconWrap}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#478BE0" strokeWidth="2">
              <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
              <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
              <line x1="12" y1="19" x2="12" y2="23"/>
              <line x1="8" y1="23" x2="16" y2="23"/>
            </svg>
          </div>
          <h1 style={styles.title}>Transcript Viewer</h1>
          <p style={styles.subtitle}>Extract and download YouTube video transcripts instantly</p>
        </motion.div>

        {/* Mode tabs */}
        <div role="tablist" aria-label="How to find a video" style={styles.tabs}>
          {[['link', 'Paste link or ID'], ['search', 'Search videos']].map(([key, label]) => (
            <button
              key={key}
              role="tab"
              type="button"
              aria-selected={mode === key}
              onClick={() => { setMode(key); setError(''); }}
              style={{ ...styles.tab, ...(mode === key ? styles.tabOn : null) }}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Search mode */}
        {mode === 'search' && (
          <>
            <div style={styles.searchCard}>
              <div style={styles.inputRow}>
                <div style={styles.inputWrap}>
                  <svg style={styles.inputIcon} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" />
                  </svg>
                  <input
                    type="text"
                    aria-label="Search YouTube"
                    placeholder="Search YouTube by title or topic"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && runSearch()}
                    style={styles.input}
                  />
                </div>
                <button onClick={runSearch} style={styles.fetchBtn} disabled={searching}>
                  {searching ? <span style={styles.spinner} /> : 'Search'}
                </button>
              </div>
            </div>

            {searchError && <div role="alert" style={styles.errorCard}>{searchError}</div>}

            {results && results.length === 0 && (
              <p style={styles.emptyText}>No videos found. Try different words.</p>
            )}

            {results && results.length > 0 && (
              <div style={styles.resultCard}>
                <div style={styles.actionBar}>
                  <span style={styles.entryCount}>{results.length} videos found</span>
                </div>
                {results.map((v) => {
                  const id = idOf(v);
                  const title = v.snippet?.title || id;
                  const thumb = v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url;
                  return (
                    <div key={id} style={styles.resRow}>
                      <button
                        type="button"
                        aria-label={`Watch ${title}`}
                        onClick={(e) => openWatch(v, e.currentTarget)}
                        style={styles.thumbBtn}
                      >
                        {thumb && <img src={thumb} alt="" style={styles.thumbImg} />}
                      </button>
                      <div style={styles.resMid}>
                        <b style={styles.resTitle}>{title}</b>
                        <span style={styles.resChannel}>{v.snippet?.channelTitle}</span>
                      </div>
                      <div style={styles.resActs}>
                        <button type="button" style={styles.actionBtn} onClick={(e) => openWatch(v, e.currentTarget)}>Watch</button>
                        <button type="button" style={styles.actionBtn} onClick={() => copyLink(id)}>
                          {linkCopied === id ? 'Copied!' : 'Copy link'}
                        </button>
                        <button type="button" style={{ ...styles.actionBtn, ...styles.actionPrimary }} onClick={() => getTranscriptFor(id)}>
                          Get transcript
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {!results && !searching && !searchError && (
              <p style={styles.emptyText}>Search for a video, then watch it, copy its link or get its transcript</p>
            )}
          </>
        )}

        {/* Search card */}
        {mode === 'link' && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          style={styles.searchCard}
        >
          <div style={styles.inputRow}>
            <div style={styles.inputWrap}>
              <svg style={styles.inputIcon} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              <input
                type="text"
                placeholder="Enter YouTube Video ID or URL"
                value={videoId}
                onChange={(e) => setVideoId(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleFetchTranscript()}
                style={styles.input}
              />
            </div>
            <button onClick={handleFetchTranscript} style={styles.fetchBtn} disabled={loading}>
              {loading ? (
                <span style={styles.spinner} />
              ) : (
                <>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="7 10 12 15 17 10"/>
                    <line x1="12" y1="15" x2="12" y2="3"/>
                  </svg>
                  Fetch Transcript
                </>
              )}
            </button>
          </div>
        </motion.div>
        )}

        {!transcript.length && !loading && !searching && !results && (
          <RecentWork
            title="Your recent transcripts"
            types={RECENT_TYPES}
            fallback={
          <PageGuide
            id="transcript"
            steps={[
              { icon: 'search', title: 'Find a video', text: 'Paste a YouTube link or ID, or search by title or topic.' },
              { icon: 'doc', title: 'Read the transcript', text: 'See every line of speech with its timestamp, in the video’s own words.' },
              { icon: 'arrow', title: 'Copy or download', text: 'Copy it, or save it as a text file with or without timestamps.' },
            ]}
            outcome="a full transcript you can search, quote from and reuse in your own content."
          />
            }
          />
        )}

        {/* Loading */}
        {mode === 'link' && loading && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            style={styles.loadingWrap}
          >
            <div style={styles.loadingDots}>
              {[0, 1, 2].map(i => (
                <motion.div
                  key={i}
                  style={styles.dot}
                  animate={{ y: [0, -8, 0] }}
                  transition={{ duration: 0.6, repeat: Infinity, delay: i * 0.15 }}
                />
              ))}
            </div>
            <span style={styles.loadingText}>Fetching transcript...</span>
            {slowFetch && (
              <span style={styles.loadingText}>
                Videos without captions are transcribed from their audio, which can take a few minutes.
              </span>
            )}
          </motion.div>
        )}

        {/* Error */}
        {mode === 'link' && error && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            style={styles.errorCard}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2">
              <circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>
            </svg>
            {error}
          </motion.div>
        )}

        {/* Transcript results */}
        {mode === 'link' && transcript.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            style={styles.resultCard}
          >
            {/* Action bar */}
            <div style={styles.actionBar}>
              <span style={styles.entryCount}>{transcript.length} entries</span>
              <div style={styles.actionBtns}>
                <button onClick={copyTranscript} style={styles.actionBtn}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                  </svg>
                  {copied ? 'Copied!' : 'Copy'}
                </button>
                <button onClick={downloadTranscript} style={styles.actionBtn}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
                  </svg>
                  Download
                </button>
                <button onClick={downloadTranscriptWithTimestamps} style={styles.actionBtn}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
                  </svg>
                  With Timestamps
                </button>
              </div>
            </div>

            {/* Transcript body */}
            <div style={styles.transcriptBody}>
              {transcript.map((entry, index) => (
                <div key={index} style={styles.entry}>
                  <span style={styles.timestamp}>
                    {new Date(entry.start * 1000).toISOString().substr(11, 8)}
                  </span>
                  <span style={styles.entryText}>{entry.text}</span>
                </div>
              ))}
            </div>
          </motion.div>
        )}

        {/* Empty state */}
        {mode === 'link' && !loading && transcript.length === 0 && !error && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.3 }}
            style={styles.emptyState}
          >
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="rgba(71,139,224,0.3)" strokeWidth="1.5">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="16" y1="13" x2="8" y2="13"/>
              <line x1="16" y1="17" x2="8" y2="17"/>
              <polyline points="10 9 9 9 8 9"/>
            </svg>
            <p style={styles.emptyText}>Enter a YouTube video ID to extract its transcript</p>
          </motion.div>
        )}
      </div>

      {watching && (
        <div style={styles.backdrop} onMouseDown={(e) => { if (e.target === e.currentTarget) closeWatch(); }}>
          <div role="dialog" aria-modal="true" aria-label={watching.snippet?.title || 'Video'} style={styles.modal}>
            <div style={styles.modalHead}>
              <h3 style={styles.modalTitle}>{watching.snippet?.title}</h3>
              <button ref={closeRef} type="button" aria-label="Close" onClick={closeWatch} style={styles.closeBtn}>×</button>
            </div>
            <div style={styles.frameWrap}>
              <iframe
                title={watching.snippet?.title || 'Video'}
                src={`https://www.youtube.com/embed/${idOf(watching)}`}
                allow="accelerometer; encrypted-media; picture-in-picture"
                allowFullScreen
                style={styles.frame}
              />
            </div>
            <div style={styles.linkRow}>
              <span style={styles.linkText}>{watchUrl(idOf(watching))}</span>
              <button type="button" style={styles.actionBtn} onClick={() => copyLink(idOf(watching))}>
                {linkCopied === idOf(watching) ? 'Copied!' : 'Copy link'}
              </button>
            </div>
          </div>
        </div>
      )}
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
  fetchBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '12px 24px',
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
    padding: '24px',
  },
  loadingDots: {
    display: 'flex',
    gap: '4px',
  },
  dot: {
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    background: '#478BE0',
  },
  loadingText: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: '14px',
  },
  errorCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    background: 'rgba(239,68,68,0.08)',
    border: '1px solid rgba(239,68,68,0.15)',
    borderRadius: '12px',
    padding: '14px 18px',
    color: '#ef4444',
    fontSize: '14px',
    marginBottom: '20px',
  },
  resultCard: {
    background: 'rgba(17,24,39,0.5)',
    border: '1px solid rgba(255,255,255,0.06)',
    borderRadius: '16px',
    overflow: 'hidden',
  },
  actionBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '14px 20px',
    borderBottom: '1px solid rgba(255,255,255,0.06)',
    flexWrap: 'wrap',
    gap: '10px',
  },
  entryCount: {
    fontSize: '13px',
    color: 'rgba(255,255,255,0.6)',
    fontWeight: 500,
  },
  actionBtns: {
    display: 'flex',
    gap: '8px',
    flexWrap: 'wrap',
  },
  actionBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 14px',
    background: 'rgba(255,255,255,0.05)',
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: '10px',
    color: 'rgba(255,255,255,0.7)',
    fontSize: '12.5px',
    fontWeight: 500,
    cursor: 'pointer',
    fontFamily: 'inherit',
    transition: 'all 0.2s',
  },
  transcriptBody: {
    maxHeight: '500px',
    overflowY: 'auto',
    padding: '16px 20px',
  },
  entry: {
    display: 'flex',
    gap: '14px',
    padding: '10px 0',
    borderBottom: '1px solid rgba(255,255,255,0.03)',
    alignItems: 'flex-start',
  },
  timestamp: {
    fontSize: '12px',
    fontWeight: 600,
    color: '#478BE0',
    fontFamily: 'monospace',
    whiteSpace: 'nowrap',
    paddingTop: '2px',
    minWidth: '70px',
  },
  entryText: {
    fontSize: '14px',
    color: 'rgba(255,255,255,0.75)',
    lineHeight: 1.6,
  },
  tabs: {
    display: 'inline-flex',
    gap: '4px',
    padding: '4px',
    marginBottom: '14px',
    background: 'rgba(255,255,255,0.04)',
    border: '1px solid rgba(255,255,255,0.07)',
    borderRadius: '12px',
  },
  tab: {
    padding: '9px 16px',
    background: 'none',
    border: 0,
    borderRadius: '9px',
    color: 'rgba(255,255,255,0.7)',
    fontSize: '13.5px',
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  tabOn: { background: 'rgba(71,139,224,0.2)', color: '#fff' },
  resRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '14px',
    padding: '12px 20px',
    borderBottom: '1px solid rgba(255,255,255,0.05)',
    flexWrap: 'wrap',
  },
  thumbBtn: {
    width: '120px',
    aspectRatio: '16 / 9',
    flex: 'none',
    padding: 0,
    border: 0,
    borderRadius: '10px',
    overflow: 'hidden',
    background: '#0f1522',
    cursor: 'pointer',
  },
  thumbImg: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  resMid: { flex: 1, minWidth: '180px', display: 'flex', flexDirection: 'column', gap: '4px' },
  resTitle: { fontSize: '14px', color: '#fff', lineHeight: 1.4 },
  resChannel: { fontSize: '12.5px', color: 'rgba(255,255,255,0.6)' },
  resActs: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
  actionPrimary: { background: 'linear-gradient(135deg, #478BE0, #2F61A0)', borderColor: 'transparent', color: '#fff' },
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
    background: 'rgba(0,2,18,0.8)',
    backdropFilter: 'blur(6px)',
  },
  modal: {
    width: 'min(860px, 100%)',
    maxHeight: '100%',
    overflowY: 'auto',
    background: '#0f1522',
    border: '1px solid rgba(255,255,255,0.13)',
    borderRadius: '20px',
    padding: '16px',
  },
  modalHead: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' },
  modalTitle: { flex: 1, minWidth: 0, margin: 0, fontSize: '16px', color: '#fff', lineHeight: 1.3 },
  closeBtn: {
    width: '36px',
    height: '36px',
    flex: 'none',
    border: 0,
    borderRadius: '10px',
    background: 'rgba(255,255,255,0.07)',
    color: '#fff',
    fontSize: '22px',
    lineHeight: 1,
    cursor: 'pointer',
  },
  frameWrap: { position: 'relative', width: '100%', aspectRatio: '16 / 9', borderRadius: '14px', overflow: 'hidden', background: '#000' },
  frame: { position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 },
  linkRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    marginTop: '12px',
    padding: '5px 5px 5px 14px',
    background: 'rgba(255,255,255,0.05)',
    borderRadius: '12px',
  },
  linkText: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '13px', color: 'rgba(255,255,255,0.7)' },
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

export default TranscriptViewer;
