import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { fetchVideos } from './youtubeApi.js';
import VideoList from './VideoList.js';
import MultiSelectBar from './components/merge/MultiSelectBar.jsx';
import { SOURCE_LIMIT_MESSAGE, toggleSource } from './utils/sourceSelection.js';
import { useToast } from './context/ToastContext.jsx';
import PageGuide from './components/ui/PageGuide.jsx';
import RecentWork from './components/ui/RecentWork.jsx';
import './SuggestedPage.css';
import { API_BASE_URL } from './config/api.js';
import { extractErrorMessage } from './utils/apiError.js';
import useSessionState, { clearSessionState } from './utils/useSessionState.js';

const suggestedTopics = [
  'Technology', 'Entertainment', 'Health', 'Business', 'Sports',
  'History', 'Education', 'Science', 'Politics', 'Music',
  'Gaming', 'Motivation', 'Self-Improvement', 'Marketing', 'Spirituality',
];

// [svg paths, gradient start, gradient end] per topic
const TOPIC_STYLE = {
  Technology: ['<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>', '#1d4ed8', '#6d28d9'],
  Entertainment: ['<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 9l5 3-5 3z"/>', '#9d174d', '#b45309'],
  Health: ['<path d="M12 21s-8-5-8-11a5 5 0 019-3 5 5 0 019 3c0 6-8 11-8 11z"/>', '#166534', '#0e7490'],
  Business: ['<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>', '#0f766e', '#1d4ed8'],
  Sports: ['<path d="M5 21V4M5 4h13l-2 4 2 4H5"/>', '#7c2d12', '#b45309'],
  History: ['<path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2zM4 19a2 2 0 002 2h13"/>', '#78350f', '#b45309'],
  Education: ['<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0114 0M17 4a4 4 0 010 8M22 21a6 6 0 00-4-5.6"/>', '#334155', '#478BE0'],
  Science: ['<path d="M9 3h6M10 3v6L4 19a1 1 0 001 2h14a1 1 0 001-2l-6-10V3"/>', '#7c2d12', '#6d28d9'],
  Politics: ['<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>', '#334155', '#6d28d9'],
  Music: ['<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>', '#334155', '#478BE0'],
  Gaming: ['<rect x="2" y="7" width="20" height="11" rx="4"/><path d="M7 10v5M5 12.5h4M16 11h.01M18 14h.01"/>', '#581c87', '#be185d'],
  Motivation: ['<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>', '#b45309', '#be185d'],
  'Self-Improvement': ['<path d="M12 19V5M5 12l7-7 7 7"/>', '#166534', '#0e7490'],
  Marketing: ['<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>', '#0f766e', '#1d4ed8'],
  Spirituality: ['<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>', '#4c1d95', '#be185d'],
};

const ICON_COMPASS = '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>';
const ICON_SEARCH = '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>';
const ICON_SPARK = '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>';

// Static, hard-coded path strings only; never pass user or API text here.
const Svg = ({ paths, className }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: paths }} />
);

const RECENT_TYPES = ['watch', 'merge'];

const SuggestedPodcastsPage = () => {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const location = useLocation();
  const token = localStorage.getItem('access_token') || '';

  // Kept for the tab, so leaving Discover and coming back does not throw away the results or the selection.
  const [selectedTopic, setSelectedTopic] = useSessionState('discover:topic', '');
  const [videos, setVideos] = useSessionState('discover:videos', []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedForMerge, setSelectedForMerge] = useSessionState('discover:selected', []);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [customTopic, setCustomTopic] = useState('');

  const handleTopicClick = useCallback(async (topic) => {
    setSelectedTopic(topic);
    setLoading(true);
    setError('');
    setVideos([]);
    setSelectedForMerge([]);

    try {
      // Preset topic buttons keep the original podcast/long-form behaviour.
      const fetchedVideos = await fetchVideos(topic, { appendPodcast: true, duration: 'long' });
      if (fetchedVideos.length === 0) {
        setError(`No videos found for "${topic}". Try another topic.`);
      }
      setVideos(fetchedVideos);
    } catch {
      setError('Failed to fetch videos. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [setSelectedTopic, setVideos, setSelectedForMerge]);

  useEffect(() => {
    // Returning with Back replays the same topic; refetching would wipe the restored selection.
    if (location.state?.topic && location.state.topic !== selectedTopic) handleTopicClick(location.state.topic);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state?.topic, handleTopicClick]);

  const handleToggleSelect = (videoId) => {
    const { selection, blocked } = toggleSource(selectedForMerge, videoId);
    if (blocked) showToast(SOURCE_LIMIT_MESSAGE, 'info');
    else setSelectedForMerge(selection);
  };

  const getSelectedVideoObjects = () =>
    videos
      .filter((v) => selectedForMerge.includes(v.id?.videoId || v.id))
      .map((v) => ({
        id: v.id?.videoId || v.id,
        title: v.snippet?.title,
        thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url,
        durationSeconds: v.duration_seconds,
      }));

  const handleMerge = async (durationMinutes) => {
    if (selectedForMerge.length < 1) return;
    setIsSubmitting(true);

    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          video_ids: selectedForMerge,
          target_duration_minutes: durationMinutes,
          generate_audio: false,
          generate_video: true,
          origin: 'discover',
        }),
      });
      const data = await res.json();
      if (data.job_id) {
        // The topic has done its job; the page opens fresh next time.
        setSelectedForMerge([]);
        setVideos([]);
        setSelectedTopic('');
        clearSessionState('discover:topic', 'discover:videos', 'discover:selected');
        navigate(`/merged-player/${data.job_id}`);
      } else {
        setError(extractErrorMessage(data, 'Server error. Please retry.'));
      }
    } catch {
      setError('Connection error. Make sure the backend is running.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemoveVideo = (videoId) =>
    setSelectedForMerge((prev) => prev.filter((id) => id !== videoId));

  const handleClearSelection = () => setSelectedForMerge([]);

  const submitCustomTopic = () => {
    const topic = customTopic.trim();
    if (!topic) return;
    handleTopicClick(topic);
    setCustomTopic('');
  };

  return (
    <div className="suggested-page">
      <div className="suggested-bg-grid" />
      <div className="suggested-bg-glow" />

      <div className="suggested-container" style={{ paddingBottom: selectedForMerge.length > 0 ? 120 : 60 }}>
        {/* Header */}
        <motion.div className="suggested-header"
          initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
          <div className="suggested-icon-wrap">
            <Svg paths={ICON_COMPASS} />
          </div>
          <h1 className="suggested-title">Discover Videos</h1>
          <p className="suggested-subtitle">Pick a topic → select videos → get an AI-powered summary in minutes</p>
        </motion.div>

        {/* Topic tiles */}
        <motion.div className="suggested-topics"
          initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
          {suggestedTopics.map((topic) => {
            const [paths, from, to] = TOPIC_STYLE[topic];
            return (
              <button
                key={topic}
                type="button"
                aria-pressed={selectedTopic === topic}
                className={`suggested-topic-btn ${selectedTopic === topic ? 'active' : ''}`}
                style={{ background: `linear-gradient(135deg, ${from}aa, ${to}88), #0f1522` }}
                onClick={() => handleTopicClick(topic)}
              >
                <Svg paths={paths} />
                <b>{topic}</b>
              </button>
            );
          })}
        </motion.div>

        {/* Custom topic search */}
        <motion.div className="suggested-custom"
          initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.18 }}>
          <div className="suggested-search">
            <Svg paths={ICON_SEARCH} />
            <input
              type="text"
              aria-label="Search any topic"
              placeholder="Search any topic not listed above..."
              value={customTopic}
              onChange={(e) => setCustomTopic(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitCustomTopic(); }}
            />
            <button type="button" onClick={submitCustomTopic}>Search</button>
          </div>
        </motion.div>

        {/* Loading */}
        {loading && (
          <div className="suggested-loading">
            <motion.div
              animate={{ rotate: 360 }}
              transition={{ duration: 0.9, repeat: Infinity, ease: 'linear' }}
              style={{ display: 'inline-block', width: 20, height: 20,
                border: '2px solid rgba(71,139,224,0.2)', borderTopColor: '#478BE0',
                borderRadius: '50%', marginRight: 10, verticalAlign: 'middle' }}
            />
            Loading videos for <strong style={{ color: '#fff' }}>{selectedTopic}</strong>…
          </div>
        )}

        {!loading && videos.length === 0 && !error && (
          <RecentWork
            title="Jump back in"
            types={RECENT_TYPES}
            fallback={
          <PageGuide
            id="discover"
            steps={[
              { icon: 'compass', title: 'Pick a topic', text: 'Choose one of the topic tiles, or search any subject that is not listed.' },
              { icon: 'grid', title: 'Select your videos', text: 'Click result cards to add them to your selection, up to 5 sources.' },
              { icon: 'film', title: 'Generate the summary', text: 'Get one summary across all selected videos, with chapters and key takeaways.' },
            ]}
            outcome="one summary that combines the best of several videos on the same topic."
          />
            }
          />
        )}

        {/* Error */}
        <AnimatePresence>
          {error && (
            <motion.div
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              style={{
                background: 'rgba(239,68,68,0.08)',
                border: '1px solid rgba(239,68,68,0.2)',
                borderRadius: 12, padding: '12px 16px', margin: '0 0 16px',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
              }}>
              <span style={{ color: '#f87171', fontSize: 13.5 }}>{error}</span>
              <button onClick={() => setError('')}
                style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontSize: 18 }}>
                ×
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Selection info pill */}
        <AnimatePresence>
          {selectedForMerge.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
              style={{
                background: 'linear-gradient(135deg, rgba(71,139,224,0.08), rgba(47,97,160,0.08))',
                border: '1px solid rgba(71,139,224,0.2)',
                borderRadius: 14, padding: '12px 18px',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                marginBottom: 20, gap: 12, flexWrap: 'wrap',
              }}>
              <span style={{ color: '#fff', fontSize: 13.5, fontWeight: 500 }}>
                <span style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: 24, height: 24, borderRadius: 6, background: '#478BE0',
                  fontSize: 12, fontWeight: 700, marginRight: 8,
                }}>{selectedForMerge.length}</span>
                {selectedForMerge.length} video{selectedForMerge.length !== 1 ? 's' : ''} selected for summary
              </span>
              <button onClick={handleClearSelection}
                style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit' }}>
                Clear all
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Video grid */}
        {!loading && videos.length > 0 && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <p style={{ margin: 0, fontSize: 13, color: 'rgba(255,255,255,0.6)', fontWeight: 500 }}>
                {videos.length} videos found for <strong style={{ color: 'rgba(255,255,255,0.6)' }}>{selectedTopic}</strong>
              </p>
              <span style={{
                fontSize: 11.5, color: 'rgba(255,255,255,0.6)', fontWeight: 500,
                padding: '4px 10px', borderRadius: 9999,
                background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)',
              }}>
                Click a card to select · then hit Summarize
              </span>
            </div>
          <VideoList
            videos={videos}
            selectedVideoIds={selectedForMerge}
            onToggleSelectForMerge={handleToggleSelect}
          />
          </>
        )}

        {/* Empty state */}
        {!loading && !selectedTopic && (
          <motion.div className="text-center py-12"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3 }}>
            <Svg className="suggested-empty-icon" paths={ICON_SPARK} />
            <p style={{ color: 'rgba(255,255,255,0.6)', fontSize: 16, fontWeight: 600, marginBottom: 8 }}>
              Pick a topic to get started
            </p>
            <p style={{ color: 'rgba(255,255,255,0.6)', fontSize: 13.5, maxWidth: 360, margin: '0 auto', lineHeight: 1.6 }}>
              Select any category above or type a custom topic — we'll fetch relevant YouTube videos instantly. Select the ones you like and get a single AI-generated summary.
            </p>
          </motion.div>
        )}
      </div>

      {/* Floating MultiSelectBar */}
      <MultiSelectBar
        selectedVideos={getSelectedVideoObjects()}
        onRemove={handleRemoveVideo}
        onClear={handleClearSelection}
        onMerge={handleMerge}
        isLoading={isSubmitting}
      />
    </div>
  );
};

export default SuggestedPodcastsPage;
