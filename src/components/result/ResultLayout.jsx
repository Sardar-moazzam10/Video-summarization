import React, { useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE_URL } from '../../config/api.js';
import QualityPanel from '../../QualityPanel.js';
import RightsPanel from '../rights/RightsPanel.jsx';
import VideoChatPanel from '../chat/VideoChatPanel.jsx';
import ReelStudioCard from '../reel/ReelStudioCard.jsx';
import { formatCompressionMetric, formatTopicsCount, resolveTopicsList } from '../../utils/resultMetrics.js';
import './result.css';

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const GATE_LABEL = {
  eligible_by_recorded_rights: { text: 'Eligible by recorded rights', icon: '✓', cls: 'ok' },
  manual_review_required: { text: 'Manual review required', icon: '⚠', cls: 'warn' },
};

const scoreTone = (score) => (score === null || score === undefined ? ['var(--rv-faint)', 'Unknown']
  : score >= 75 ? ['var(--rv-green)', 'Good']
  : score >= 55 ? ['var(--rv-amber)', 'Fair']
  : ['#ef4444', 'Low']);

function Ring({ score }) {
  const [color] = scoreTone(score);
  const shown = score === null || score === undefined ? '–' : `${Math.round(score)}%`;
  return (
    <div className="rv-ring" style={{ '--p': score ?? 0, '--c': color }}><i>{shown}</i></div>
  );
}

/**
 * Result page body: header, hero (video + at a glance) and tabs. Every panel stays
 * mounted (inactive ones are only hidden) so chat history, reel candidates and
 * quality scores load once and nothing is lost when switching tabs.
 */
export default function ResultLayout({
  mergeId, subtitleText, jobQuery, resultData, richOutput, summary, metadata,
  summaryPending, isFinal, videoUrl, videoRef, audioUrl, warning, previewOnly,
  downloadAllowed, copySummaryAllowed, txtExportAllowed, pdfExportAllowed,
  videoIds, displayLanguage, pendingSlot,
  onBack, onSeek, onDownloadExport, onAutoCompile, isCompiling, compileError,
}) {
  // Deep link, e.g. /merged-player/<id>?tab=reels from the Reels page.
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') || 'summary');
  const [menuOpen, setMenuOpen] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [quality, setQuality] = useState(null);
  const [reelsAvailable, setReelsAvailable] = useState(false);
  const menuRef = useRef(null);

  const summaryUnavailable = Boolean(resultData?.summary_unavailable);
  const takeaways = richOutput?.key_takeaways || [];
  const actionSteps = richOutput?.action_steps || [];
  const chapters = richOutput?.chapters || [];
  const quotes = richOutput?.best_quotes || [];
  const topics = resolveTopicsList(metadata?.topics_found, resultData?.concepts);
  const hasExport = !summaryPending && (copySummaryAllowed || txtExportAllowed || pdfExportAllowed || downloadAllowed);
  const timedChapters = chapters.filter((c) => c.timestamp_seconds !== undefined && c.timestamp_seconds !== null);

  const title = useMemo(() => {
    const names = videoIds.map((id) => resultData?.source_titles?.[id]).filter(Boolean);
    if (videoIds.length === 1 && names[0]) return names[0];
    if (jobQuery) return `Topic summary: “${jobQuery}”`;
    if (videoIds.length > 1) {
      return names.length ? `${names[0]} + ${videoIds.length - 1} more` : `Merged summary of ${videoIds.length} videos`;
    }
    return 'Your video summary';
  }, [jobQuery, videoIds, resultData?.source_titles]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [menuOpen]);

  const copyText = () => {
    const text = [
      richOutput?.tldr ? `TL;DR: ${richOutput.tldr}\n` : '',
      `SUMMARY:\n${summary}\n`,
      takeaways.length
        ? `${resultData?.content_type === 'narrative' ? 'KEY EVENTS' : 'KEY TAKEAWAYS'}:\n${takeaways.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n`
        : '',
      chapters.length ? `CHAPTERS:\n${chapters.map((c, i) => `${i + 1}. ${c.title}\n${c.text}`).join('\n\n')}\n` : '',
      actionSteps.length ? `ACTION STEPS:\n${actionSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n` : '',
    ].filter(Boolean).join('\n');
    navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const tabs = [
    { id: 'summary', label: 'Summary' },
    (takeaways.length > 0 || actionSteps.length > 0) && { id: 'points', label: 'Key points', n: takeaways.length + actionSteps.length },
    chapters.length > 0 && { id: 'chapters', label: 'Chapters', n: chapters.length },
    quotes.length > 0 && { id: 'quotes', label: 'Quotes', n: quotes.length },
    { id: 'chat', label: 'Ask the video' },
    videoUrl && reelsAvailable && { id: 'reels', label: 'Reels studio' },
    isFinal && { id: 'trust', label: 'Quality & rights' },
  ].filter(Boolean);
  const activeTab = tabs.some((t) => t.id === tab) ? tab : 'summary';

  const openTab = (id) => {
    setTab(id);
    // After the panel un-hides: bring its top just under the fixed navbar, and keep the chosen tab inside the swipeable row.
    requestAnimationFrame(() => {
      document.getElementById(`rv-tab-${id}`)?.scrollIntoView({ inline: 'center', block: 'nearest' });
      document.getElementById(`rv-panel-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };
  const onTabKey = (e, i) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    setTab(next.id);
    document.getElementById(`rv-tab-${next.id}`)?.focus();
  };

  const stats = metadata && [
    { label: 'Topics Found', value: formatTopicsCount(metadata.topics_found, resultData?.concepts), color: 'var(--rv-blue)' },
    { label: 'Text Retained', value: formatCompressionMetric(metadata.compression_ratio, metadata.total_source_words, metadata.output_words), color: 'var(--rv-green)' },
    { label: 'Output Words', value: summaryUnavailable ? '—' : (metadata.output_words ?? '—'), color: 'var(--rv-purple)' },
    { label: videoUrl ? 'Videos Merged' : 'Sources Processed', value: metadata.video_count || '-', color: 'var(--rv-amber)' },
  ];

  const gate = GATE_LABEL[resultData?.publication_gate_status] || { text: 'Public publication restricted', icon: '🔒', cls: 'warn' };
  const statusOk = isFinal && !summaryUnavailable;
  // The scorecard is computed in the background; until real scores arrive show "measuring", not "Unknown".
  const qualityReady = Boolean(quality) && !quality.unavailable && quality.evaluation_state !== 'running'
    && (quality.summary_score != null || quality.video_score != null);

  const keywordCoverage = resultData?.selected_keywords?.length > 0 && (() => {
    const structuredCoverage = resultData?.structured_text_output?.keyword_coverage || [];
    const coverageByKeyword = new Map(structuredCoverage.map((item) => [item.keyword, item.status]));
    const clips = resultData.highlight_segments || [];
    const covered = new Set(clips.flatMap((clip) => clip.keyword_matches || []));
    // "supported" can rest on a single clip; the count shows how much of the
    // selection is really about the keyword and how much is related filler.
    const clipsMatching = (keyword) => clips.filter((clip) => (clip.keyword_matches || []).includes(keyword)).length;
    return (
      <div className="rv-kw" data-testid="keyword-coverage">
        <p className="rv-eyebrow" style={{ margin: 0 }}>Requested topic coverage</p>
        {resultData.selected_keywords.map((keyword) => {
          const coverage = coverageByKeyword.get(keyword) || (covered.has(keyword) ? 'supported' : 'unsupported');
          return (
            <p key={keyword}>
              {coverage === 'supported' ? '✓' : coverage === 'partial' ? '◐' : '○'}{' '}
              {keyword}: {clips.length > 0 && coverage !== 'unsupported'
                ? `${clipsMatching(keyword)} of ${clips.length} selected clips match it — `
                : ''}{coverage === 'supported'
                ? 'supported by selected source evidence'
                : coverage === 'partial'
                ? 'partially supported by selected source evidence'
                : 'no meaningful supporting evidence found'}
            </p>
          );
        })}
      </div>
    );
  })();

  return (
    <div className="rv">
      <button type="button" className="rv-back" onClick={onBack}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>
        Back to Search
      </button>

      <header className="rv-head">
        <div style={{ minWidth: 0 }}>
          <h1>{title}</h1>
          <div className="rv-chips">
            <span className={`rv-chip ${statusOk ? 'ok' : 'warn'}`}>{statusOk && <span aria-hidden="true">✓</span>}<span>{subtitleText}</span></span>
            {jobQuery && <span className="rv-chip topic">Topic <b>“{jobQuery}”</b></span>}
            {videoIds.length > 0 && <span className="rv-chip">{videoIds.length} {videoIds.length === 1 ? 'video' : 'videos'}</span>}
            {resultData?.target_duration_minutes && <span className="rv-chip">{resultData.target_duration_minutes} min summary</span>}
            {richOutput?.style_applied && <span className="rv-chip">Style: {richOutput.style_applied}</span>}
          </div>
        </div>
        {hasExport && (
          <div className="rv-actions" ref={menuRef}>
            {copySummaryAllowed && (
              <button type="button" className="rv-btn desk" onClick={copyText}>{copied ? 'Copied ✓' : 'Copy Text'}</button>
            )}
            <button type="button" className="rv-btn primary desk" aria-haspopup="true" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
              ⬇ Export ▾
            </button>
            <div className="rv-menu" role="menu" hidden={!menuOpen}>
              {txtExportAllowed && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onDownloadExport('text'); }}>Download TXT <small>.txt</small></button>}
              {pdfExportAllowed && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onDownloadExport('pdf'); }}>Download PDF <small>.pdf</small></button>}
              {downloadAllowed && resultData?.video_download_url && (
                <button type="button" role="menuitem" onClick={() => window.open(`${API_BASE_URL}${resultData.video_download_url}`, '_blank', 'noopener,noreferrer')}>Download Video <small>.mp4</small></button>
              )}
              {downloadAllowed && resultData?.audio_download_url && (
                <button type="button" role="menuitem" onClick={() => window.open(`${API_BASE_URL}${resultData.audio_download_url}`, '_blank', 'noopener,noreferrer')}>Download Audio <small>.mp3</small></button>
              )}
              {!downloadAllowed && (
                <button type="button" role="menuitem" className="locked" aria-disabled="true" title="Media download is not allowed by product policy for this source">Media files locked <small>🔒</small></button>
              )}
            </div>
          </div>
        )}
      </header>

      {warning && (
        <div className="rv-banner" role="alert">
          <span aria-hidden="true">!</span>
          <div><h4>Video Warning</h4><p>{warning}</p></div>
        </div>
      )}

      <div className="rv-tabs-wrap">
        <div className="rv-tabs" role="tablist" aria-label="Result sections">
          {tabs.map((t, i) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`rv-tab-${t.id}`}
              aria-controls={`rv-panel-${t.id}`}
              aria-selected={activeTab === t.id}
              tabIndex={activeTab === t.id ? 0 : -1}
              className="rv-tab"
              onClick={() => openTab(t.id)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              {t.label}{t.n ? <span className="n">{t.n}</span> : null}
            </button>
          ))}
        </div>
      </div>

      <section className={`rv-hero${videoUrl ? ' has-video' : ''}`} aria-label="Overview">
        {videoUrl && (
          <div>
            <div className="rv-player-label"><span className="rv-eyebrow" style={{ margin: 0 }}>Video Highlights</span></div>
            <div className="rv-player">
              {previewOnly && (
                <div className="rv-pill">
                  <button type="button" aria-expanded={noticeOpen} onClick={() => setNoticeOpen((v) => !v)}>
                    🔒 <strong>Private Preview Only.</strong> <span aria-hidden="true">ⓘ</span>
                  </button>
                  <div className="detail" hidden={!noticeOpen}>
                    Rights for reuse/publication are not verified. Do not publish or redistribute without permission.
                  </div>
                </div>
              )}
              <video ref={videoRef} key={videoUrl} src={videoUrl} controls playsInline preload="metadata" poster="">
                <source src={videoUrl} type="video/mp4" />
                Your browser does not support the video tag.
              </video>
            </div>
            {timedChapters.length > 0 && (
              <div className="rv-quick" aria-label="Jump to chapter">
                <span className="rv-eyebrow" style={{ margin: 0 }}>Jump to</span>
                <div className="rv-qj">
                  {timedChapters.map((c, i) => (
                    <button key={i} type="button" onClick={() => onSeek(c.timestamp_seconds)} title={`Jump to ${c.timestamp_label || 'chapter'}`}>
                      <b>{c.timestamp_label || fmtTime(c.timestamp_seconds)}</b>{c.title}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <aside className="rv-card rv-glance" aria-label="At a glance">
          {summaryPending ? (
            <div><p className="rv-eyebrow">TL;DR</p><span className="rv-skel" /><span className="rv-skel" style={{ width: '80%' }} /></div>
          ) : richOutput?.tldr ? (
            <div><p className="rv-eyebrow">TL;DR</p><p className="rv-tldr">{richOutput.tldr}</p></div>
          ) : null}

          {keywordCoverage}

          {stats && (
            <div className="rv-stats" aria-label="Summary statistics">
              {stats.map((stat) => (
                <div className="rv-stat" key={stat.label}>
                  <b style={{ color: stat.color }}>{stat.value}</b>
                  <span>{stat.label}</span>
                </div>
              ))}
            </div>
          )}
        </aside>

        {/* Own full-width row: inside the narrow side panel these three rows made it
            far taller than the video, leaving a dead block under the player. */}
        {isFinal && (
          <div className="rv-health">
            {!summaryUnavailable && !qualityReady && !(quality && quality.unavailable) && (
              <div className="rv-hrow" aria-live="polite">
                <div className="rv-ring"><i>…</i></div>
                <div className="t"><b>Quality check</b><span>Measuring summary and video quality…</span></div>
              </div>
            )}
            {!summaryUnavailable && qualityReady && (
              <>
                <div className="rv-hrow">
                  <Ring score={quality.summary_score} />
                  <div className="t"><b>AI summary · {scoreTone(quality.summary_score)[1]}</b><span>{quality.check_a?.verdict || 'source transcript coverage'}</span></div>
                  <button type="button" className="rv-link" onClick={() => openTab('trust')}>Details</button>
                </div>
                <div className="rv-hrow">
                  <Ring score={quality.video_score} />
                  <div className="t"><b>Clip evidence · {scoreTone(quality.video_score)[1]}</b><span>{quality.check_b?.verdict || 'supports summary points'}</span></div>
                  <button type="button" className="rv-link" onClick={() => openTab('trust')}>Details</button>
                </div>
              </>
            )}
            <div className="rv-hrow">
              <span className={`rv-chip ${gate.cls}`}>{gate.icon} {gate.text}</span>
              <span style={{ flex: 1 }} />
              <button type="button" className="rv-link" onClick={() => openTab('trust')}>Rights</button>
            </div>
          </div>
        )}
      </section>

      {/* SUMMARY */}
      <section className="rv-panel" role="tabpanel" id="rv-panel-summary" aria-labelledby="rv-tab-summary" hidden={activeTab !== 'summary'}>
        {summaryPending && pendingSlot}
        <div className="rv-cols main">
          <div className="rv-card rv-pad">
            <h3>AI Summary</h3>
            <div className="rv-prose">
              {summaryPending ? (
                <p style={{ fontStyle: 'italic', opacity: 0.6 }}>Generating AI summary…</p>
              ) : summaryUnavailable ? (
                <p style={{ fontStyle: 'italic', color: 'rgba(245,158,11,0.85)' }}>
                  {displayLanguage(resultData.detected_language)} transcript detected, but an English transcript could not be generated.
                </p>
              ) : resultData?.structured_text_output?.summary?.length > 0 ? (
                resultData.structured_text_output.summary.map((paragraph, index) => <p key={index}>{paragraph.text}</p>)
              ) : (
                <p>{summary}</p>
              )}
            </div>
            {!summaryPending && !summaryUnavailable && metadata?.output_words ? (
              <div className="rv-meta"><span>{metadata.output_words} words</span></div>
            ) : null}
          </div>
          <div className="rv-aside-stick" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
            {topics.length > 0 && (
              <div className="rv-card rv-pad">
                <h3>Key Topics</h3>
                <div className="rv-topics">{topics.slice(0, 10).map((topic, idx) => <span key={idx} className="rv-chip">{topic}</span>)}</div>
              </div>
            )}
            {(richOutput?.who_should_watch || richOutput?.who_can_skip) && (
              <div className="rv-card rv-pad">
                <h3>Who it&apos;s for</h3>
                <div className="rv-who">
                  {richOutput.who_should_watch && <div className="yes"><b>Who Should Watch</b>{richOutput.who_should_watch}</div>}
                  {richOutput.who_can_skip && <div className="no"><b>Who Can Skip</b>{richOutput.who_can_skip}</div>}
                </div>
              </div>
            )}
            {audioUrl && (
              <div className="rv-card rv-pad rv-audio">
                <h3>Summary Audio</h3>
                <audio controls><source src={audioUrl} type="audio/mpeg" /></audio>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* KEY POINTS */}
      {(takeaways.length > 0 || actionSteps.length > 0) && (
        <section className="rv-panel" role="tabpanel" id="rv-panel-points" aria-labelledby="rv-tab-points" hidden={activeTab !== 'points'}>
          <div className={`rv-cols ${takeaways.length > 0 && actionSteps.length > 0 ? 'two' : ''}`}>
            {takeaways.length > 0 && (
              <div className="rv-card rv-pad">
                <h3>{resultData?.content_type === 'narrative' ? 'Key Events' : 'Key Takeaways'}</h3>
                <ul className="rv-checks">
                  {takeaways.map((item, idx) => <li key={idx}><span className="ic">✓</span><span>{item}</span></li>)}
                </ul>
              </div>
            )}
            {actionSteps.length > 0 && (
              <div className="rv-card rv-pad">
                <h3>Action Steps</h3>
                <ol className="rv-steps">{actionSteps.map((step, idx) => <li key={idx}>{step}</li>)}</ol>
              </div>
            )}
          </div>
        </section>
      )}

      {/* CHAPTERS */}
      {chapters.length > 0 && (
        <section className="rv-panel" role="tabpanel" id="rv-panel-chapters" aria-labelledby="rv-tab-chapters" hidden={activeTab !== 'chapters'}>
          <div className="rv-card rv-pad">
            <h3>Chapters</h3>
            <div className="rv-chapters">
              {chapters.map((ch, idx) => {
                const timed = ch.timestamp_seconds !== undefined && ch.timestamp_seconds !== null;
                const body = (
                  <>
                    <span className={`time${timed ? '' : ' none'}`}>{timed ? (ch.timestamp_label || fmtTime(ch.timestamp_seconds)) : String(idx + 1).padStart(2, '0')}</span>
                    <span style={{ minWidth: 0 }}><b>{ch.title}</b><span className="tx">{ch.text}</span></span>
                  </>
                );
                return timed && videoUrl ? (
                  <button key={idx} type="button" className="rv-chapter" onClick={() => onSeek(ch.timestamp_seconds)} title={`Jump to ${ch.timestamp_label || 'chapter'}`}>{body}</button>
                ) : (
                  <div key={idx} className="rv-chapter">{body}</div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* QUOTES */}
      {quotes.length > 0 && (
        <section className="rv-panel" role="tabpanel" id="rv-panel-quotes" aria-labelledby="rv-tab-quotes" hidden={activeTab !== 'quotes'}>
          <div className="rv-quotes">
            {quotes.map((q, idx) => (
              <div key={idx} className="rv-quote">
                <p>&quot;{q.text}&quot;</p>
                <div className="qrow">
                  <span>{q.speaker ? `— ${q.speaker}` : 'Verbatim from the transcript'}</span>
                  <button type="button" className="rv-link" onClick={() => navigator.clipboard?.writeText(q.text)}>Copy</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* CHAT */}
      <section className="rv-panel" role="tabpanel" id="rv-panel-chat" aria-labelledby="rv-tab-chat" hidden={activeTab !== 'chat'}>
        {/* key: a different job must start from its own stored history, not inherit this one's */}
        <VideoChatPanel key={mergeId} mergeId={mergeId} onSeek={onSeek} />
      </section>

      {/* REELS */}
      {videoUrl && (
        <section className="rv-panel" role="tabpanel" id="rv-panel-reels" aria-labelledby="rv-tab-reels" hidden={activeTab !== 'reels'}>
          <ReelStudioCard mergeId={mergeId} onAvailability={setReelsAvailable} />
        </section>
      )}

      {/* QUALITY & RIGHTS */}
      {isFinal && (
        <section className="rv-panel" role="tabpanel" id="rv-panel-trust" aria-labelledby="rv-tab-trust" hidden={activeTab !== 'trust'}>
          <div className="rv-cols two" style={{ alignItems: 'start' }}>
            <div>
              {!summaryUnavailable && <QualityPanel mergeId={mergeId} delay={0.18} onData={setQuality} />}
              {summaryUnavailable && (
                <div className="rv-card rv-pad" style={{ borderColor: 'rgba(245,158,11,0.2)', background: 'rgba(245,158,11,0.04)' }}>
                  <h3 style={{ color: '#f59e0b' }}>Quality Check Unavailable</h3>
                  <p className="rv-note" style={{ margin: 0 }}>
                    Quality evaluation requires a written summary. No summary was generated
                    because the transcript language ({displayLanguage(resultData.detected_language)}) is not
                    supported. VidFusion currently supports English-language summarization.
                  </p>
                </div>
              )}
            </div>
            <div className="rv-flush"><RightsPanel jobId={mergeId} initialGateStatus={resultData?.publication_gate_status} /></div>
          </div>
        </section>
      )}

      <div className="rv-foot">
        <button type="button" className="rv-btn primary" onClick={onBack}>Create Another Summary</button>
        {/* Only offered when this job has no video yet — with one, the button
            would just re-do work the page is already showing. */}
        {!videoUrl && (
          <button
            type="button"
            className="rv-btn"
            style={{ opacity: isCompiling ? 0.7 : 1, cursor: isCompiling ? 'not-allowed' : 'pointer' }}
            onClick={onAutoCompile}
            disabled={isCompiling}
            title={`Generate a video highlight reel from ${videoIds.length || 1} source video${videoIds.length > 1 ? 's' : ''}`}
          >
            {isCompiling ? 'Generating...' : 'Generate Video Highlights'}
          </button>
        )}
      </div>
      {compileError && <p className="rv-err">{compileError}</p>}

      {hasExport && (
        <div className="rv-mbar">
          {copySummaryAllowed && <button type="button" className="rv-btn" onClick={copyText}>{copied ? 'Copied ✓' : 'Copy'}</button>}
          <button type="button" className="rv-btn primary" onClick={() => setMenuOpen((v) => !v)}>⬇ Export</button>
        </div>
      )}
    </div>
  );
}
