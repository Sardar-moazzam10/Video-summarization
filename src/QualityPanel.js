import React, { useEffect, useState, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { API_BASE_URL, authenticatedFetch } from './config/api.js';
import { extractErrorMessage, userSafe } from './utils/apiError.js';

/**
 * Quality scorecard panel — shows TWO separate scores for a completed job:
 *
 *   Summary score (Check A): is the AI summary a faithful summary of the
 *       original video?  (summary vs original transcript)
 *   Video score (Check B): do the generated highlight clips represent the
 *       summary?  (clip transcripts vs summary) — expected to be high.
 *
 * Standard scores (keyword + semantic similarity) load automatically.
 * An optional detailed-analysis action can replace the standard scores with
 * richer findings when that capability is enabled.
 */

function scoreColor(score) {
  if (score === null || score === undefined) return '#6b7280';
  if (score >= 75) return '#22c55e';   // green  — good
  if (score >= 55) return '#f59e0b';   // amber  — fair
  return '#ef4444';                    // red    — weak
}

function ScoreDial({ label, sublabel, score }) {
  const color = scoreColor(score);
  const display = score === null || score === undefined ? '–' : `${Math.round(score)}%`;
  const pct = score === null || score === undefined ? 0 : score;
  const r = 34;
  const circ = 2 * Math.PI * r;

  return (
    <div style={dialStyles.wrap}>
      <div style={dialStyles.ringBox}>
        <svg width="90" height="90" viewBox="0 0 90 90" style={{ transform: 'rotate(-90deg)' }}>
          <circle cx="45" cy="45" r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="7" />
          <circle
            cx="45" cy="45" r={r} fill="none"
            stroke={color} strokeWidth="7" strokeLinecap="round"
            strokeDasharray={`${circ}`}
            strokeDashoffset={`${circ * (1 - pct / 100)}`}
            style={{ transition: 'stroke-dashoffset 0.6s ease, stroke 0.4s ease' }}
          />
        </svg>
        <span style={{ ...dialStyles.value, color }}>{display}</span>
      </div>
      <span style={dialStyles.label}>{label}</span>
      <span style={dialStyles.sub}>{sublabel}</span>
    </div>
  );
}

function DetailList({ title, items }) {
  const texts = (items || []).map((it) => (typeof it === 'string' ? it : it?.text)).filter(Boolean);
  if (texts.length === 0) return null;
  return (
    <div style={{ marginTop: 10 }}>
      <span style={panelStyles.detailTitle}>{title}</span>
      <ul style={panelStyles.detailUl}>
        {texts.slice(0, 5).map((text, i) => (
          <li key={i} style={panelStyles.detailLi}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

export default function QualityPanel({ mergeId, delay = 0.18, onData }) {
  const [data, setData] = useState(null);
  // Lets a parent (the result page's "at a glance" card) reuse these scores without refetching.
  const onDataRef = useRef(onData);
  onDataRef.current = onData;
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState('');

  const fetchScores = useCallback(async (withDetailedAnalysis) => {
    const url = `${API_BASE_URL}/api/v1/merge/${mergeId}/evaluate?llm=${withDetailedAnalysis ? 'true' : 'false'}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), withDetailedAnalysis ? 195000 : 100000);
    try {
      const res = await authenticatedFetch(url, { signal: controller.signal });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(extractErrorMessage(body, "Couldn't check the quality of this summary. Please try again later."));
      }
      return res.json();
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new Error('The quality check took too long. Please try again later.');
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }, [mergeId]);

  // Fast scores on mount
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchScores(false)
      .then((d) => { if (alive) { setData(d); setError(''); onDataRef.current?.(d); } })
      .catch((e) => { if (alive) setError(userSafe(e.message, "Couldn't check the quality of this summary. Please try again later.")); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [fetchScores]);

  // Reactive poll if scorecard is currently running in background
  useEffect(() => {
    if (data?.evaluation_state === 'running') {
      const timer = setTimeout(() => {
        fetchScores(false)
          .then((d) => {
            if (d) {
              setData(d);
              setError('');
              onDataRef.current?.(d);
            }
          })
          .catch(() => {});
      }, 3000);
      return () => clearTimeout(timer);
    }
  // Depends on `data` itself: while the state stays "running" each poll still yields a new
  // object, which re-arms the timer. Depending on the state string polled only once.
  }, [data, fetchScores]);

  // Optional detailed scores on button click
  const runDetailed = async () => {
    setAnalyzing(true);
    setError('');
    try {
      const d = await fetchScores(true);
      setData(d);
      onDataRef.current?.(d);
    } catch (e) {
      setError(userSafe(e.message, "Couldn't check the quality of this summary. Please try again later."));
    } finally {
      setAnalyzing(false);
    }
  };

  if (loading || data?.evaluation_state === 'running') {
    return (
      <motion.div style={panelStyles.card} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay }}>
        <div style={panelStyles.header}>
          <span style={panelStyles.title}>Quality Check</span>
        </div>
        <p style={panelStyles.muted}>Measuring summary & video quality…</p>
      </motion.div>
    );
  }

  if (error && !data) {
    return (
      <motion.div style={panelStyles.card} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay }}>
        <div style={panelStyles.header}><span style={panelStyles.title}>Quality Check</span></div>
        <p style={{ ...panelStyles.muted, color: '#f59e0b' }}>{error}</p>
      </motion.div>
    );
  }

  // Backend returned { unavailable: true } — no summary was generated so scoring
  // is impossible.  Render a controlled notice instead of crashing on missing data.
  if (data?.unavailable) {
    return (
      <motion.div style={panelStyles.card} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay }}>
        <div style={panelStyles.header}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <span style={panelStyles.title}>Quality Check Unavailable</span>
        </div>
        <p style={{ ...panelStyles.muted, marginTop: 6 }}>
          {/* Results saved before the reasons were reworded carry technical text; the state says what happened. */}
          {['unavailable', 'failed'].includes(data.evaluation_state)
            ? "We couldn't check the quality of this summary. Please try again later."
            : userSafe(data.reason, 'No written summary was made for this video’s language, so there is nothing to check.')}
        </p>
      </motion.div>
    );
  }


  const a = data.check_a || {};
  const b = data.check_b || {};
  // No highlight video means nothing to check yet; showing an empty score
  // (or the evaluator's reason) would only add noise next to the
  // "Generate Video Highlights" button.
  const videoChecked = data.video_score !== null && data.video_score !== undefined;
  const aLlm = a.llm_judge || {};
  const bLlm = b.llm_judge || {};

  return (
    <motion.div style={panelStyles.card} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay }}>
      <div style={panelStyles.header}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2">
          <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
        </svg>
        <span style={panelStyles.title}>Quality Check</span>
        {data.llm_used && <span style={panelStyles.badgeMode}>Detailed check</span>}
      </div>

      <p style={panelStyles.intro}>
        How much of the videos the summary covers, and whether the clips back up its points.
        It does not check sound or picture quality.
      </p>

      {/* Scores beside their verdicts on a wide screen, stacked on a narrow one. */}
      <div style={panelStyles.body}>
      <div style={panelStyles.dials}>
        <ScoreDial
          label="AI Summary"
          sublabel="source transcript coverage"
          score={data.summary_score}
        />
        {videoChecked && (
          <ScoreDial
            label="Clip Evidence"
            sublabel="supports summary points"
            score={data.video_score}
          />
        )}
      </div>

      {/* Per-score verdicts */}
      <div style={panelStyles.verdicts}>
        {a.verdict && <p style={panelStyles.verdict}><b style={{ color: scoreColor(data.summary_score) }}>Summary:</b> {a.verdict}</p>}
        {videoChecked && b.verdict && <p style={panelStyles.verdict}><b style={{ color: scoreColor(data.video_score) }}>Video:</b> {b.verdict}</p>}
      </div>
      </div>

      {/* Detailed findings only appear when detailed analysis is available */}
      {data.llm_used && (
        <div style={panelStyles.details}>
          <DetailList title="Possibly guessed / unsupported in summary" items={aLlm.hallucinations} />
          <DetailList title="Important points the summary missed" items={aLlm.missing_key_points} />
          <DetailList title="Summary points missing from the video" items={bLlm.summary_points_missing_from_clips} />
        </div>
      )}

      {/* Temporarily disabled detailed-analysis action */}
      {false && !data.llm_used && (
        <button
          style={{ ...panelStyles.button, opacity: analyzing ? 0.6 : 1, cursor: analyzing ? 'wait' : 'pointer' }}
          onClick={runDetailed}
          disabled={analyzing}
        >
          {analyzing ? 'Analyzing…' : 'Run detailed analysis'}
        </button>
      )}
      {error && data && <p style={{ ...panelStyles.muted, color: '#f59e0b', marginTop: 8 }}>{error}</p>}
    </motion.div>
  );
}

const dialStyles = {
  wrap: { display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, minWidth: 120 },
  ringBox: { position: 'relative', width: 90, height: 90, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  value: { position: 'absolute', fontSize: 20, fontWeight: 800 },
  label: { marginTop: 8, fontSize: 14, fontWeight: 700, color: '#fff' },
  sub: { fontSize: 11, color: 'rgba(255,255,255,0.6)', textAlign: 'center' },
};

const panelStyles = {
  card: {
    background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 16, padding: 22, marginBottom: 20,
  },
  header: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 },
  title: { fontSize: 16, fontWeight: 700, color: '#fff' },
  badgeMode: {
    marginLeft: 'auto', fontSize: 11, fontWeight: 600, color: 'rgba(255,255,255,0.6)',
    background: 'rgba(255,255,255,0.06)', padding: '3px 8px', borderRadius: 20,
  },
  intro: { fontSize: 12.5, color: 'rgba(255,255,255,0.6)', margin: '0 0 16px', lineHeight: 1.5 },
  body: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '12px 28px' },
  dials: { display: 'flex', gap: 16, justifyContent: 'center', flexWrap: 'wrap', flex: '0 1 auto' },
  verdicts: { flex: '1 1 280px', minWidth: 0 },
  verdict: { fontSize: 12.5, color: 'rgba(255,255,255,0.7)', margin: '4px 0', lineHeight: 1.45 },
  details: { marginTop: 8, borderTop: '1px solid rgba(255,255,255,0.07)', paddingTop: 8 },
  detailTitle: { fontSize: 12, fontWeight: 700, color: 'rgba(255,255,255,0.75)' },
  detailUl: { margin: '4px 0 0', paddingLeft: 18 },
  detailLi: { fontSize: 12, color: 'rgba(255,255,255,0.6)', margin: '2px 0', lineHeight: 1.4 },
  button: {
    marginTop: 18, width: '100%', padding: '11px 16px', borderRadius: 10, border: 'none',
    background: 'linear-gradient(135deg, #478BE0, #a855f7)', color: '#fff',
    fontSize: 13.5, fontWeight: 600,
  },
  muted: { fontSize: 13, color: 'rgba(255,255,255,0.6)', margin: 0 },
};
