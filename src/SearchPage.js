import useDialogA11y from './utils/useDialogA11y.js';
import React, { useState, useEffect, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import SearchBar from './SearchBar.js';
import VideoList from './VideoList.js';
import { fetchRecommended, fetchVideos } from './youtubeApi.js';
import MultiSelectBar from './components/merge/MultiSelectBar.jsx';
import './Background.css';
import './search-page.css';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import { extractErrorMessage } from './utils/apiError.js';
import { capSources, getSourceLimit, sourceLimitMessage, toggleSource, useSourceLimit } from './utils/sourceSelection.js';
import { useToast } from './context/ToastContext.jsx';
import { clearSession } from './utils/session.js';
import RecentWork from './components/ui/RecentWork.jsx';

const EXAMPLE_QUERIES = [
  'Lex Fridman Podcast',
  'Andrew Huberman sleep science',
  'Tim Ferriss productivity',
  'How money works explained',
  'Deep work Cal Newport',
  'Morning routine habits',
];

export const buildMergeRequest = (videoIds, durationMinutes, query, allowPartial = false) => ({
  video_ids: videoIds,
  target_duration_minutes: durationMinutes,
  generate_audio: false,
  generate_video: true,
  summary_scope: 'overall',
  source_scope: videoIds.length === 1 ? 'single' : 'multi',
  origin: 'search',
  discovery_query: (query || '').trim() || undefined,
  ...(allowPartial ? { allow_partial_sources: true } : {}),
});

const RECENT_TYPES = ['merge'];
const NO_TYPES = [];

const SearchPage = () => {
  const maxSources = useSourceLimit('overall');
  const [videos, setVideos] = useState([]);
  const [noResults, setNoResults] = useState(false);
  const [selectedForMerge, setSelectedForMerge] = useState(() => {
    try {
      const saved = sessionStorage.getItem('selectedForMerge');
      return saved ? capSources(JSON.parse(saved), getSourceLimit('overall')) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      sessionStorage.setItem('selectedForMerge', JSON.stringify(selectedForMerge));
    } catch {}
  }, [selectedForMerge]);

  const [isLoading, setIsLoading] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [searchQuery, setSearchQuery] = useState(
    () => sessionStorage.getItem('normalSearchQuery') || ''
  );
  const [licenseFilter, setLicenseFilter] = useState('any');
  const [preflightData, setPreflightData] = useState(null);
  const [showPreflightModal, setShowPreflightModal] = useState(false);
  const preflightRef = useDialogA11y(showPreflightModal, () => setShowPreflightModal(false));
  const [pendingDuration, setPendingDuration] = useState(null);
  const [isPreflighting, setIsPreflighting] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useToast();

  const username = JSON.parse(localStorage.getItem('user'))?.username;

  useEffect(() => {
    // Same lifetime as the query and selection (this tab), so the three can't drift apart.
    localStorage.removeItem('searchedVideos');
    try {
      const storedVideos = JSON.parse(sessionStorage.getItem('searchedVideos'));
      if (Array.isArray(storedVideos)) setVideos(storedVideos);
    } catch {
      sessionStorage.removeItem('searchedVideos');
    }
  }, []);

  const handleSearch = useCallback(async (query, selectedLicense = licenseFilter) => {
    const normalizedQuery = (query || '').trim();
    setSearchQuery(normalizedQuery);
    sessionStorage.setItem('normalSearchQuery', normalizedQuery);
    setSelectedForMerge([]);
    sessionStorage.removeItem('selectedForMerge');
    setErrorMsg('');
    setNoResults(false);
    setIsLoading(true);
    setIsSearching(true);

    try {
      // Search YouTube with optional license filter and rights enrichment
      const fetchedVideos = await fetchVideos(query, {
        license: selectedLicense,
        includeRights: true,
      });
      setVideos(fetchedVideos);
      try {
        sessionStorage.setItem('searchedVideos', JSON.stringify(fetchedVideos));
      } catch {
        // Over quota: the results still show, they just won't survive a reload.
      }
      setNoResults(fetchedVideos.length === 0);

      if (username && query) {
        authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username, type: 'search', origin: 'search', query,
            // The top result gives the search its card image in the Library.
            videoIds: fetchedVideos[0]?.id?.videoId ? [fetchedVideos[0].id.videoId] : undefined,
            timestamp: new Date().toISOString(),
          }),
        }).catch(() => {});
      }
    } catch (e) {
      setVideos([]);
      setNoResults(false);
      setErrorMsg(e?.message || 'Failed to fetch videos. Please try again.');
    } finally {
      setIsLoading(false);
      setIsSearching(false);
    }
  }, [username]);

  // Opened from a Library search card: run that search.
  const requestedQuery = location.state?.query;
  useEffect(() => {
    if (requestedQuery) handleSearch(requestedQuery, licenseFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedQuery]);

  const clearSearch = () => {
    setVideos([]);
    setSearchQuery('');
    setSelectedForMerge([]);
    setNoResults(false);
    setErrorMsg('');
    ['searchedVideos', 'normalSearchQuery', 'selectedForMerge'].forEach((key) => sessionStorage.removeItem(key));
  };

  const handleToggleSelectForMerge = (videoId) => {
    const { selection, blocked } = toggleSource(selectedForMerge, videoId, maxSources);
    if (blocked) showToast(sourceLimitMessage(maxSources), 'info');
    else setSelectedForMerge(selection);
  };

  // Videos offered on the start screen. They can be selected and summarized like results.
  const [recommended, setRecommended] = useState(null);
  useEffect(() => {
    let alive = true;
    fetchRecommended('search').then((data) => { if (alive) setRecommended(data?.items?.length ? data : { items: [] }); });
    return () => { alive = false; };
  }, []);
  // What is on screen to pick from: search results, or the recommendations before any search.
  const pool = videos.length > 0 ? videos : (recommended?.items || []);

  const getSelectedVideoObjects = () =>
    pool
      .filter((v) => selectedForMerge.includes(v.id?.videoId))
      .map((v) => ({
        id: v.id?.videoId,
        title: v.snippet?.title,
        thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url,
        durationSeconds: v.duration_seconds,
      }));

  const executeMergeJob = async (videoIds, durationMinutes, allowPartial = false) => {
    setIsLoading(true);
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildMergeRequest(
          videoIds, durationMinutes, searchQuery, allowPartial
        )),
      });
      if (res.status === 401) {
        clearSession();
        navigate('/login', { state: { sessionExpired: true } });
        return;
      }
      const data = await res.json();
      if (data.job_id) {
        // The search has done its job; the page opens fresh next time.
        clearSearch();
        navigate(`/merged-player/${data.job_id}`);
      } else {
        setErrorMsg(
          extractErrorMessage(data, 'Server error during summarization. Please retry.')
        );
      }
    } catch {
      setErrorMsg('Connection error. Make sure the backend is running.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleMerge = async (durationMinutes) => {
    if (selectedForMerge.length < 1) {
      setErrorMsg('Please select at least 1 video to summarize.');
      return;
    }
    setErrorMsg('');
    setIsLoading(true);

    try {
      // Step 1: Preflight check before expensive merge creation if multi-video
      if (selectedForMerge.length > 1) {
        setIsPreflighting(true);
        const pfRes = await authenticatedFetch(`${API_BASE_URL}/api/v1/merge/preflight`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ video_ids: selectedForMerge }),
        });

        if (pfRes.status === 401) {
          clearSession();
          navigate('/login', { state: { sessionExpired: true } });
          return;
        }

        if (pfRes.ok) {
          const pfData = await pfRes.json();
          if (!pfData.can_merge || (pfData.unavailable_video_ids && pfData.unavailable_video_ids.length > 0)) {
            // Unavailable sources detected! Halt before creating any merge job.
            setPreflightData(pfData);
            setPendingDuration(durationMinutes);
            setShowPreflightModal(true);
            setIsLoading(false);
            setIsPreflighting(false);
            return;
          }
        }
        setIsPreflighting(false);
      }

      // If all sources ready or single source, proceed to normal merge
      await executeMergeJob(selectedForMerge, durationMinutes, false);
    } catch {
      setErrorMsg('Connection error. Make sure the backend is running.');
      setIsLoading(false);
      setIsPreflighting(false);
    }
  };

  const handleConfirmPartialMerge = async () => {
    setShowPreflightModal(false);
    if (!preflightData?.ready_video_ids?.length) {
      setErrorMsg('No ready sources available to merge.');
      return;
    }
    await executeMergeJob(preflightData.ready_video_ids, pendingDuration, true);
  };

  const handleRemoveVideo = (videoId) =>
    setSelectedForMerge((prev) => prev.filter((id) => id !== videoId));

  const handleClearSelection = () => {
    setSelectedForMerge([]);
    sessionStorage.removeItem('selectedForMerge');
  };

  return (
    <div className={`vf-sr${videos.length > 0 ? ' vf-sr--results' : ''}`}>
      <motion.div className="vf-kw-hero"
        initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
        <span className="vf-kw-pill"><b />AI video search</span>
        <h1>Search &amp; Summarize</h1>
        <p className="vf-kw-sub">
          Find YouTube videos, select up to {maxSources} sources, and get one AI-powered summary.
        </p>

        <SearchBar initialQuery={searchQuery} busy={isSearching} onSearch={(q) => handleSearch(q, licenseFilter)} onClear={clearSearch} />

        <div className="vf-sr-lic">
          <span id="vf-sr-lic-label">Filter by reusable license</span>
          <div className="vf-sr-chips" role="group" aria-labelledby="vf-sr-lic-label">
            <button
              type="button"
              data-testid="license-filter-all"
              className="vf-sr-chip"
              aria-pressed={licenseFilter === 'any'}
              onClick={() => {
                setLicenseFilter('any');
                if (searchQuery) handleSearch(searchQuery, 'any');
              }}
            >
              All videos
            </button>
            <button
              type="button"
              data-testid="license-filter-cc"
              className="vf-sr-chip"
              aria-pressed={licenseFilter === 'creativeCommon'}
              onClick={() => {
                setLicenseFilter('creativeCommon');
                if (searchQuery) handleSearch(searchQuery, 'creativeCommon');
              }}
            >
              Creative Commons (CC BY)
            </button>
          </div>
        </div>

        <div className="vf-kw-info">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
          </svg>
          <span>Searches YouTube by <b>video title or topic</b> and returns the full video list</span>
          <button type="button" onClick={() => navigate('/search-by-keywords')}>Search inside transcripts →</button>
        </div>

      </motion.div>

      {/* Error banner */}
      <AnimatePresence>
        {errorMsg && (
          <motion.div
            className="max-w-2xl mx-auto mb-6"
            role="alert"
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8 }}
          >
            <div style={{
              background: 'rgba(239,68,68,0.08)',
              border: '1px solid rgba(239,68,68,0.2)',
              borderRadius: 12,
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}>
              <span style={{ color: '#f87171', fontSize: 13.5, fontWeight: 500 }}>{errorMsg}</span>
              <button onClick={() => setErrorMsg('')}
                style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontSize: 18, lineHeight: 1 }}>
                ×
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Results */}
      <div className="pb-36">
        {isLoading && !videos.length ? (
          <ul className="vf-sr-skel" role="status" aria-label="Searching videos">
            {Array.from({ length: 6 }, (_, i) => <li key={i}><div /><span /><span /></li>)}
          </ul>
        ) : noResults ? (
          <motion.div className="text-center py-20" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}>
            <div className="text-6xl mb-4">🔍</div>
            <h2 className="text-2xl font-bold mb-2" style={{ color: 'rgba(255,255,255,0.7)' }}>No Videos Found</h2>
            <p style={{ color: 'rgba(255,255,255,0.6)' }}>Try different keywords or search another topic!</p>
          </motion.div>
        ) : videos.length > 0 ? (
          <>
            {/* Results count */}
            <motion.div className="vf-sr-count mx-auto mb-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              <p style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.6)', fontWeight: 500 }}>
                {videos.length} video{videos.length !== 1 ? 's' : ''} found · select up to {maxSources} to summarize
              </p>
            </motion.div>


            <VideoList
              videos={videos}
              selectedVideoIds={selectedForMerge}
              onToggleSelectForMerge={handleToggleSelectForMerge}
            />
          </>
        ) : !isLoading ? (
          <>
            {/* One row of suggestions; the cards below it are the recommendations. */}
            <RecentWork
              title="Your recent summaries"
              types={recommended?.items.length ? NO_TYPES : RECENT_TYPES}
              origin="search"
              includeUnlabelled
              onPickSearch={(q) => handleSearch(q, licenseFilter)}
              examples={EXAMPLE_QUERIES}
              fallback={recommended && recommended.items.length === 0 ? (
                <ol className="vf-sr-steps" aria-label="How it works">
                  <li><i>1</i><div><b>Search a topic or title</b><span>Type any YouTube video title or subject, for example “Andrew Huberman sleep”.</span></div></li>
                  <li><i>2</i><div><b>Select your videos</b><span>Click a result card to add it to your selection, up to {maxSources} sources.</span></div></li>
                  <li><i>3</i><div><b>Generate the summary</b><span>Get chapters, key takeaways and a highlight reel in the original voices.</span></div></li>
                </ol>
              ) : null}
            />
            {recommended?.items.length > 0 && (
              <section className="vf-reco" aria-label="Recommended videos">
                <div className="vf-recent-head">
                  <h2>Recommended for you</h2>
                  <span className="vf-reco-why">
                    {recommended.own ? `Because you searched “${recommended.basis}”` : `A place to start: “${recommended.basis}”`}
                  </span>
                </div>
                <VideoList
                  videos={recommended.items}
                  selectedVideoIds={selectedForMerge}
                  onToggleSelectForMerge={handleToggleSelectForMerge}
                />
              </section>
            )}
          </>
        ) : null}
      </div>

      <MultiSelectBar
        selectedVideos={getSelectedVideoObjects()}
        onRemove={handleRemoveVideo}
        onClear={handleClearSelection}
        onMerge={handleMerge}
        isLoading={isLoading || isPreflighting}
      />

      {/* Transcript Preflight Modal */}
      <AnimatePresence>
        {showPreflightModal && preflightData && (
          <motion.div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <motion.div
              ref={preflightRef}
              role="dialog"
              aria-modal="true"
              aria-label="Transcript preflight check"
              tabIndex={-1}
              data-testid="preflight-failure-modal"
              className="w-full max-w-lg bg-dark-900 border border-dark-700 rounded-2xl p-6 shadow-2xl space-y-5"
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
            >
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center text-xl font-bold">
                  ⚠️
                </div>
                <div>
                  <h3 className="text-lg font-bold text-white">Transcript Preflight Check</h3>
                  <p className="text-xs text-dark-400">Unavailable sources detected before merge</p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 text-center py-2 bg-dark-800/60 rounded-xl border border-dark-700/60">
                <div className="p-2">
                  <div className="text-xs text-dark-400 font-medium">Requested</div>
                  <div className="text-xl font-bold text-white" data-testid="preflight-requested-count">
                    {preflightData.total_count}
                  </div>
                </div>
                <div className="p-2">
                  <div className="text-xs text-green-400 font-medium">Ready</div>
                  <div className="text-xl font-bold text-green-400" data-testid="preflight-ready-count">
                    {preflightData.ready_count}
                  </div>
                </div>
                <div className="p-2">
                  <div className="text-xs text-rose-400 font-medium">Unavailable</div>
                  <div className="text-xl font-bold text-rose-400" data-testid="preflight-unavailable-count">
                    {preflightData.unavailable_video_ids?.length || 0}
                  </div>
                </div>
              </div>

              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                <p className="text-xs font-semibold uppercase tracking-wider text-dark-400">Source Breakdown</p>
                {Object.entries(preflightData.sources || {}).map(([vid, info]) => {
                  const matchingVideo = pool.find(v => (v.id?.videoId || v.id) === vid);
                  const title = matchingVideo?.snippet?.title || vid;
                  return (
                    <div
                      key={vid}
                      className={`p-3 rounded-xl border flex items-center justify-between text-xs ${
                        info.ready
                          ? 'bg-green-500/10 border-green-500/30 text-green-300'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                      }`}
                    >
                      <div className="truncate mr-2 font-medium">
                        {info.ready ? '✓ ' : '✗ '} {title}
                      </div>
                      <div className="text-[11px] opacity-80 flex-shrink-0">
                        {info.ready ? 'Ready' : (info.error || 'No fast transcript')}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="text-xs text-dark-400 bg-dark-800/40 p-3 rounded-xl border border-dark-700/40 leading-relaxed">
                <strong className="text-white">Strict Source Policy:</strong> By default, multi-video merge jobs do not silently proceed with missing sources. No background merge job has been created.
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  data-testid="preflight-cancel-btn"
                  onClick={() => setShowPreflightModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-dark-800 hover:bg-dark-700 text-dark-300 hover:text-white border border-dark-600 transition cursor-pointer"
                >
                  Cancel
                </button>
                {preflightData.ready_count > 0 && (
                  <button
                    type="button"
                    data-testid="proceed-partial-merge-btn"
                    onClick={handleConfirmPartialMerge}
                    className="px-4 py-2 rounded-xl text-xs font-semibold bg-accent-600 hover:bg-accent-500 text-white shadow-lg transition cursor-pointer"
                  >
                    Proceed with {preflightData.ready_count} Available Source{preflightData.ready_count > 1 ? 's' : ''}
                  </button>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default SearchPage;
