import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { useToast } from '../context/ToastContext.jsx';
import ShellIcon from '../shell/ShellIcon.jsx';
import ReelPreviewModal from '../components/reel/ReelPreviewModal.jsx';
import { deleteSummary } from '../utils/deleteSummary.js';
import { userSafe } from '../utils/apiError.js';
import {
  FILTERS, ORIGINS, ORIGIN_FILTERS, TYPES, countByFilter, countByOrigin, groupByDate, groupVersions,
  matchesQuery, parseTimestamp, reelToItem, targetFor, timeAgo, toCard,
} from './libraryModel.js';
import './library.css';

const TYPE_ICON = { merge: 'film', reel: 'reel', search: 'search', watch: 'play', 'transcript-view': 'doc' };
const ORIGIN_LABEL = { any: 'Anywhere', ...ORIGINS };
// Reel preview links are signed for 15 minutes; reload before reusing an older list.
const TOKEN_FRESH_MS = 10 * 60 * 1000;
const FILTER_LABEL = { all: 'All', ...Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v.filter])) };

function Thumb({ card }) {
  const { thumbs, type } = card;
  if (!thumbs.length) {
    return (
      <div className={`vf-lib-ph vf-lib-ph--${type}`} aria-hidden="true">
        <ShellIcon name={TYPE_ICON[type]} size={34} />
      </div>
    );
  }
  return (
    <div className={`vf-lib-thumbs vf-lib-thumbs--${thumbs.length}`} aria-hidden="true">
      {thumbs.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
    </div>
  );
}

// A summary is deleted for good, so it asks first; other entries only leave the list.
const deletesSummary = (card) => card.type === 'merge' && Boolean(card.raw.jobId);

function LibraryCard({ card, onDelete, onOpenReel, expanded, onToggleVersions }) {
  const [confirming, setConfirming] = useState(false);
  const target = targetFor(card.raw);
  const versions = card.versions?.length || 0;
  const body = (
    <>
      <div className="vf-lib-media">
        <Thumb card={card} />
        <span className={`vf-lib-tag vf-lib-tag--${card.type}`}>{TYPES[card.type].label}</span>
      </div>
      <div className="vf-lib-body">
        <h3 className="vf-lib-title">{card.title}</h3>
        <p className="vf-lib-meta">{card.meta} · {timeAgo(card.timestamp)}</p>
      </div>
    </>
  );
  return (
    <li className="vf-lib-card">
      {card.type === 'reel'
        ? <button type="button" className="vf-lib-open vf-lib-open--btn" onClick={() => onOpenReel(card)} aria-label={`Play ${card.title}`}>{body}</button>
        : target
          ? <Link className="vf-lib-open" to={target.to} state={target.state} aria-label={`Open ${card.title}`}>{body}</Link>
          : <div className="vf-lib-open vf-lib-open--static">{body}</div>}
      {versions > 0 && (
        <button type="button" className="vf-lib-versions" aria-expanded={expanded} onClick={() => onToggleVersions(card)}>
          {expanded ? 'Hide older versions' : `${versions + 1} versions`}
        </button>
      )}
      {confirming ? (
        <div className="vf-lib-delconfirm" role="alertdialog" aria-label={`Delete ${card.title}`}>
          <span>Delete this summary everywhere?</span>
          <button type="button" className="vf-lib-danger" onClick={() => { setConfirming(false); onDelete(card); }}>Delete</button>
          <button type="button" className="vf-lib-ghost" onClick={() => setConfirming(false)}>Keep</button>
        </div>
      ) : (
        <button
          type="button" className="vf-lib-del"
          onClick={() => (deletesSummary(card) ? setConfirming(true) : onDelete(card))}
          aria-label={deletesSummary(card) ? `Delete the summary ${card.title}` : `Remove ${card.title} from library`}
        >
          <ShellIcon name="trash" size={16} />
        </button>
      )}
    </li>
  );
}

const SkeletonGrid = () => (
  <ul className="vf-lib-grid" aria-hidden="true">
    {Array.from({ length: 6 }, (_, i) => (
      <li key={i} className="vf-lib-card vf-lib-card--skel"><div className="vf-lib-media" /><div className="vf-lib-body"><span /><span /></div></li>
    ))}
  </ul>
);

export default function HistoryPage() {
  const { showToast } = useToast();
  const [rows, setRows] = useState([]);
  const [reels, setReels] = useState([]);
  const [reelsLoadedAt, setReelsLoadedAt] = useState(0);
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [filter, setFilter] = useState('all');
  const [origin, setOrigin] = useState('any');
  const [openVersions, setOpenVersions] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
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

  // Reels live in their own store. The library still opens if they cannot be loaded.
  const loadReels = useCallback(async (signal) => {
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/mine`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = (await res.json()).reels || [];
      setReels(list);
      setReelsLoadedAt(Date.now());
      return list;
    } catch (err) {
      if (!signal?.aborted) console.error('Could not load reels for the library:', err);
      return [];
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadReels(controller.signal);
    return () => controller.abort();
  }, [loadReels]);

  const cards = useMemo(
    () => [...rows.map(toCard), ...reels.map((r) => toCard(reelToItem(r)))]
      .sort((a, b) => parseTimestamp(b.timestamp) - parseTimestamp(a.timestamp)),
    [rows, reels]
  );
  const counts = useMemo(() => countByFilter(cards), [cards]);
  const originCounts = useMemo(() => countByOrigin(cards), [cards]);
  const visible = useMemo(() => {
    const shown = cards.filter((c) => (filter === 'all' || c.type === filter)
      && (origin === 'any' || c.origin === origin) && matchesQuery(c, query));
    // Repeat summaries of the same videos fold into one card; its older versions unfold on request.
    return groupVersions(shown).flatMap((c) => (c.versions?.length && openVersions.has(c.key) ? [c, ...c.versions] : [c]));
  }, [cards, filter, origin, query, openVersions]);
  const groups = useMemo(() => groupByDate(visible), [visible]);
  const total = rows.length + reels.length;

  const toggleVersions = (card) => setOpenVersions((prev) => {
    const next = new Set(prev);
    if (next.has(card.key)) next.delete(card.key); else next.add(card.key);
    return next;
  });

  const openReel = async (card) => {
    let reel = card.raw;
    if (Date.now() - reelsLoadedAt > TOKEN_FRESH_MS) {
      const fresh = await loadReels();
      reel = fresh.find((r) => r.job_id === reel.job_id && r.reel_id === reel.reel_id);
      if (!reel) return;
    }
    setPreview({ ...reel, candidate: { title: reel.title } });
  };

  const removeReel = async (card) => {
    const before = reels;
    setReels((prev) => prev.filter((r) => !(r.job_id === card.raw.job_id && r.reel_id === card.raw.reel_id)));
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/reel/${card.raw.job_id}/${card.raw.reel_id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Could not delete the reel:', err);
      setReels(before);
      showToast('Could not delete that short. Please try again.', 'error');
    }
  };

  const remove = async (card) => {
    if (card.type === 'reel') { await removeReel(card); return; }
    const before = rows;
    if (deletesSummary(card)) {
      const jobId = card.raw.jobId;
      setRows((prev) => prev.filter((r) => r.jobId !== jobId));
      try {
        await deleteSummary(jobId);
        setReels((prev) => prev.filter((r) => r.job_id !== jobId));
      } catch (err) {
        console.error('Could not delete the summary:', err);
        setRows(before);
        showToast(userSafe(err.message, 'Could not delete that summary. Please try again.'), 'error');
      }
      return;
    }
    setRows((prev) => prev.filter((r) => r !== card.raw));
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history/delete-one`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, timestamp: card.raw.timestamp }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error('not deleted');
    } catch {
      setRows(before);
      showToast('Could not remove that item. Please try again.', 'error');
    }
  };

  const clearAll = async () => {
    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history/delete/${username}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error('not cleared');
      setRows([]);
    } catch {
      showToast('Could not clear your library. Please try again.', 'error');
    } finally {
      setConfirmClear(false);
    }
  };

  return (
    <div className="vf-lib">
      <header className="vf-lib-head">
        <div>
          <h1>Library</h1>
          <p>Everything you’ve created and explored, in one place.</p>
        </div>
        <Link to="/search-by-title" className="vf-lib-new"><ShellIcon name="plus" size={18} />New summary</Link>
      </header>

      <div className="vf-lib-tools">
        <label className="vf-lib-search">
          <ShellIcon name="search" size={18} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your library"
            aria-label="Search your library"
          />
        </label>
        <div className="vf-lib-chips" role="group" aria-label="Filter by type">
          {FILTERS.map((f) => (
            <button key={f} type="button" className={`vf-lib-chip${filter === f ? ' is-on' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {FILTER_LABEL[f]}<span>{counts[f]}</span>
            </button>
          ))}
        </div>
        {total > 0 && (
          <div className="vf-lib-chips vf-lib-origins" role="group" aria-label="Filter by where it was made">
            <span className="vf-lib-from">Made in</span>
            {ORIGIN_FILTERS.map((o) => (
              <button key={o} type="button" className={`vf-lib-chip vf-lib-chip--sm${origin === o ? ' is-on' : ''}`} aria-pressed={origin === o} onClick={() => setOrigin(o)}>
                {ORIGIN_LABEL[o]}<span>{originCounts[o]}</span>
              </button>
            ))}
          </div>
        )}
        {rows.length > 0 && (confirmClear ? (
          <div className="vf-lib-confirm" role="alertdialog" aria-label="Clear library">
            <span>Remove everything?</span>
            <button type="button" className="vf-lib-danger" onClick={clearAll}>Yes, clear</button>
            <button type="button" className="vf-lib-ghost" onClick={() => setConfirmClear(false)}>Cancel</button>
          </div>
        ) : (
          <button type="button" className="vf-lib-ghost vf-lib-clear" onClick={() => setConfirmClear(true)}>Clear all</button>
        ))}
      </div>

      {status === 'loading' && <SkeletonGrid />}

      {status === 'error' && (
        <div className="vf-lib-state" role="alert">
          <h2>We couldn’t load your library</h2>
          <p>Check your connection and try again.</p>
          <button type="button" className="vf-lib-new" onClick={load}><ShellIcon name="retry" size={18} />Try again</button>
        </div>
      )}

      {status === 'ready' && total === 0 && (
        <div className="vf-lib-state">
          <div className="vf-lib-state-ic"><ShellIcon name="film" size={30} /></div>
          <h2>Your library is empty</h2>
          <p>Summaries you create, videos you watch and transcripts you open will show up here.</p>
          <Link to="/search-by-title" className="vf-lib-new"><ShellIcon name="plus" size={18} />Create your first summary</Link>
        </div>
      )}

      {status === 'ready' && total > 0 && visible.length === 0 && (
        <div className="vf-lib-state">
          <h2>Nothing matches</h2>
          <p>Try a different word, or switch the filter back to All.</p>
          <button type="button" className="vf-lib-ghost" onClick={() => { setQuery(''); setFilter('all'); setOrigin('any'); }}>Reset filters</button>
        </div>
      )}

      {status === 'ready' && groups.map((group) => (
        <section key={group.label} className="vf-lib-group" aria-label={group.label}>
          <h2 className="vf-lib-gh">{group.label}<span>{group.cards.length}</span></h2>
          <ul className="vf-lib-grid">
            {group.cards.map((card) => (
              <LibraryCard
                key={card.key}
                card={card}
                onDelete={remove}
                onOpenReel={openReel}
                expanded={openVersions.has(card.key)}
                onToggleVersions={toggleVersions}
              />
            ))}
          </ul>
        </section>
      ))}

      <ReelPreviewModal isOpen={Boolean(preview)} onClose={() => setPreview(null)} reelData={preview} API_BASE_URL={API_BASE_URL} />
    </div>
  );
}
