import React, { useState, useEffect } from 'react';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';

/**
 * RightsPanel - Result view panel for source rights, attribution, and publication guidance.
 *
 * Distinguishes private study summary export (unrestricted) from public publication.
 * Each video is one card: its rights, the notes about it, and how much of it was used.
 */
const GATE_TEXT = {
  eligible_by_recorded_rights: 'Can be published',
  manual_review_required: 'Needs review before publishing',
  restricted_by_product_policy: 'Private use only',
};
const EVIDENCE_TEXT = {
  verified_metadata: 'License checked on YouTube',
  permission_recorded: 'Permission recorded',
  user_attested: 'Declared by you',
  unverified: 'License not checked',
};
const words = (value) => String(value || '').replaceAll('_', ' ');

function formatSeconds(sec) {
  if (!sec || Number.isNaN(sec)) return '0s';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  if (m > 0 && s > 0) return `${m}m ${s}s`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

// The server's notes are written for the rights record; users get the same meaning in plain words.
const PLAIN_NOTES = [
  [/CC BY metadata reflects platform status/i, 'YouTube lists these videos as Creative Commons. That does not cover music or clips from other people inside them, and an owner can change it later.'],
  [/Attribution statement required/i, 'Credit the creators when you publish.'],
  [/Standard YouTube License/i, 'Standard YouTube license: the owner has not allowed reuse.'],
  [/does not explicitly grant both adaptation and publication/i, 'The permission you recorded does not cover both editing and publishing.'],
  [/requires (manual )?review/i, 'Needs a check before publishing.'],
];
const plainNote = (note) => (PLAIN_NOTES.find(([pattern]) => pattern.test(note)) || [null, note])[1];

/** Notes naming one video go on that video's card; the rest are shown once for the whole summary. */
function splitNotes(warnings, sourceIds) {
  const general = [];
  const bySource = {};
  warnings.forEach((note) => {
    const id = sourceIds.find((sid) => sid && note.includes(sid));
    if (!id) { general.push(plainNote(note)); return; }
    (bySource[id] = bySource[id] || []).push(plainNote(note));
  });
  return { general: [...new Set(general)], bySource };
}

function SourceCard({ title, rights, usage, notes }) {
  const ratio = usage?.usage_ratio ? Math.round(usage.usage_ratio * 100) : 0;
  const gate = rights?.publication_gate_status || 'restricted_by_product_policy';
  return (
    <article className="rounded-xl border border-dark-700 bg-dark-800/70 p-3.5 text-xs flex flex-col gap-2 min-w-0">
      <h4 className="font-semibold text-sm text-white leading-snug line-clamp-2" title={title}>{title}</h4>
      {rights && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-dark-300">
          <span className="px-2 py-0.5 rounded-full bg-dark-700/80 text-dark-100 font-medium">{GATE_TEXT[gate] || words(gate)}</span>
          <span>{EVIDENCE_TEXT[rights.verification_status] || words(rights.verification_status || 'unverified')}</span>
        </div>
      )}
      {notes.map((note) => <p key={note} className="text-amber-200/90 leading-snug m-0">{note}</p>)}
      {usage && (
        <div className="mt-auto pt-1">
          <dl className="grid grid-cols-3 gap-2 m-0">
            <div><dt className="text-dark-400">Video length</dt><dd className="m-0 font-medium text-dark-100">{formatSeconds(usage.source_media_seconds)}</dd></div>
            <div><dt className="text-dark-400">Used</dt><dd className="m-0 font-medium text-dark-100">{formatSeconds(usage.used_seconds)} ({ratio}%)</dd></div>
            <div><dt className="text-dark-400">Longest clip</dt><dd className="m-0 font-medium text-dark-100">{formatSeconds(usage.max_continuous_interval_seconds)}</dd></div>
          </dl>
          <div className="w-full bg-dark-700/60 rounded-full h-1.5 mt-2 overflow-hidden" aria-hidden="true">
            <div className="bg-gradient-to-r from-accent-500 to-primary-500 h-1.5 rounded-full" style={{ width: `${Math.min(100, Math.max(2, ratio))}%` }} />
          </div>
          <p className="m-0 mt-1.5 text-dark-400">{usage.clip_count} {usage.clip_count === 1 ? 'clip' : 'clips'} used</p>
        </div>
      )}
    </article>
  );
}

const RightsPanel = ({ jobId, initialGateStatus = 'manual_review_required' }) => {
  const [manifest, setManifest] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!jobId) return;

    let isMounted = true;
    setLoading(true);

    authenticatedFetch(`${API_BASE_URL}/api/v1/rights/job/${jobId}/manifest`)
      .then((res) => {
        if (!res.ok) throw new Error('Could not fetch rights manifest');
        return res.json();
      })
      .then((data) => {
        if (isMounted) setManifest(data);
      })
      .catch((err) => {
        console.warn('[RightsPanel] Manifest fetch failed:', err);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [jobId]);

  const gateStatus = manifest?.publication_gate_status || initialGateStatus;
  const rawWarnings = manifest?.gate_warnings || [];
  const warnings = Array.from(
    new Set(rawWarnings.map((w) => (typeof w === 'string' ? w.trim() : '')).filter(Boolean))
  );
  const attributionBlock = manifest?.attribution_block;

  const rightsSources = manifest?.sources || [];
  const usageById = manifest?.source_reuse_report?.sources || {};
  const ids = [...rightsSources.map((s) => s.source_id), ...Object.keys(usageById)].filter((id, i, all) => id && all.indexOf(id) === i);
  const { general: generalNotes, bySource: notesBySource } = splitNotes(warnings, ids);
  const totalOutput = manifest?.source_reuse_report?.total_output_seconds;

  const handleCopyAttribution = () => {
    if (!attributionBlock) return;
    navigator.clipboard.writeText(attributionBlock);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getGateBadge = () => {
    switch (gateStatus) {
      case 'eligible_by_recorded_rights':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-950/60 text-emerald-300 border border-emerald-500/40">
            <span>✓</span> You can publish this
          </span>
        );
      case 'manual_review_required':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-950/60 text-amber-300 border border-amber-500/40">
            <span>⚠️</span> Check rights before publishing
          </span>
        );
      case 'restricted_by_product_policy':
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-dark-800 text-dark-300 border border-dark-600">
            <span>🔒</span> For private use only
          </span>
        );
    }
  };

  return (
    <div className="bg-dark-900/80 rounded-2xl border border-dark-700/80 p-5 shadow-xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-dark-700">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-dark-800 flex items-center justify-center text-lg border border-dark-600">
            ⚖️
          </div>
          <div>
            <h3 className="font-semibold text-white text-base">
              Rights & Publication Guidance
            </h3>
            <p className="text-xs text-dark-400 mt-0.5">
              What you may do with this summary, and how much of each video it uses.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {getGateBadge()}
          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            aria-expanded={isExpanded}
            className="p-1.5 text-dark-400 hover:text-white hover:bg-dark-800 rounded-lg transition-colors text-xs font-medium"
          >
            {isExpanded ? '▲ Hide' : '▼ Details'}
          </button>
        </div>
      </div>

      {/* Primary Study Notice */}
      <div className="mt-3 p-2.5 rounded-xl bg-dark-800/60 border border-dark-700 text-xs text-dark-300 flex items-start gap-2">
        <span className="text-sm">ℹ️</span>
        <div>
          {gateStatus === 'eligible_by_recorded_rights' ? (
            <>These videos allow reuse with credit. You can export the notes and the highlight video;
            if you publish it, include the credits below.</>
          ) : (
            <>You can read and export the notes (TXT/PDF) and watch the highlight video here.
            Downloading or posting the video is turned off, because the video owners have not allowed reuse.</>
          )}
        </div>
      </div>

      {isExpanded && (
        <div className="mt-4 space-y-4">
          {generalNotes.length > 0 && (
            <div className="bg-amber-950/20 border border-amber-600/30 rounded-xl p-3 text-xs text-amber-200 space-y-1">
              <span className="font-semibold block text-amber-300">Good to know</span>
              <ul className="list-disc list-inside space-y-0.5">
                {generalNotes.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </div>
          )}

          {ids.length > 0 && (
            <section aria-label="Videos used">
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
                <span className="text-xs font-semibold text-white">Videos used</span>
                {totalOutput > 0 && (
                  <span className="text-xs text-dark-400">Summary video: <b className="text-accent-400 font-semibold">{formatSeconds(totalOutput)}</b></span>
                )}
              </div>
              <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))' }}>
                {ids.map((id) => {
                  const rights = rightsSources.find((s) => s.source_id === id);
                  return (
                    <SourceCard
                      key={id}
                      title={rights?.title || id}
                      rights={rights}
                      usage={usageById[id]}
                      notes={notesBySource[id] || []}
                    />
                  );
                })}
              </div>
            </section>
          )}

          {attributionBlock && (
            <div className="bg-dark-800/80 rounded-xl p-3 border border-dark-700 text-xs">
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-semibold text-white">Credits to include when you publish</span>
                <button
                  type="button"
                  onClick={handleCopyAttribution}
                  className="px-2 py-1 rounded bg-dark-700 hover:bg-dark-600 text-dark-200 text-xs font-medium transition-colors"
                >
                  {copied ? '✓ Copied!' : 'Copy credits'}
                </button>
              </div>
              <pre className="p-2 rounded bg-dark-900/90 text-dark-300 font-mono text-[11px] whitespace-pre-wrap overflow-x-auto border border-dark-700">
                {attributionBlock}
              </pre>
            </div>
          )}

          {loading && (
            <p className="text-xs text-dark-400 italic">Loading…</p>
          )}
        </div>
      )}
    </div>
  );
};

export default RightsPanel;
