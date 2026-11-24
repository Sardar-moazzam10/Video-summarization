import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from '../config/api.js';
import { useToast } from '../context/ToastContext.jsx';
import ShellIcon from '../shell/ShellIcon.jsx';
import {
  FILTERS, TYPES, countByFilter, groupByDate, matchesQuery, targetFor, timeAgo, toCard,
} from './libraryModel.js';
import './library.css';

const TYPE_ICON = { merge: 'film', search: 'search', watch: 'play', 'transcript-view': 'doc' };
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

function LibraryCard({ card, onDelete }) {
  const target = targetFor(card.raw);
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
      {target
        ? <Link className="vf-lib-open" to={target.to} state={target.state} aria-label={`Open ${card.title}`}>{body}</Link>
        : <div className="vf-lib-open vf-lib-open--static">{body}</div>}
      <button type="button" className="vf-lib-del" onClick={() => onDelete(card)} aria-label={`Remove ${card.title} from library`}>
        <ShellIcon name="trash" size={16} />
      </button>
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
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [filter, setFilter] = useState('all');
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

  const cards = useMemo(() => rows.map(toCard), [rows]);
  const counts = useMemo(() => countByFilter(cards), [cards]);
  const visible = useMemo(
    () => cards.filter((c) => (filter === 'all' || c.type === filter) && matchesQuery(c, query)),
    [cards, filter, query]
  );
  const groups = useMemo(() => groupByDate(visible), [visible]);

  const remove = async (card) => {
    const before = rows;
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

      {status === 'ready' && rows.length === 0 && (
        <div className="vf-lib-state">
          <div className="vf-lib-state-ic"><ShellIcon name="film" size={30} /></div>
          <h2>Your library is empty</h2>
          <p>Summaries you create, videos you watch and transcripts you open will show up here.</p>
          <Link to="/search-by-title" className="vf-lib-new"><ShellIcon name="plus" size={18} />Create your first summary</Link>
        </div>
      )}

      {status === 'ready' && rows.length > 0 && visible.length === 0 && (
        <div className="vf-lib-state">
          <h2>Nothing matches</h2>
          <p>Try a different word, or switch the filter back to All.</p>
          <button type="button" className="vf-lib-ghost" onClick={() => { setQuery(''); setFilter('all'); }}>Reset filters</button>
        </div>
      )}

      {status === 'ready' && groups.map((group) => (
        <section key={group.label} className="vf-lib-group" aria-label={group.label}>
          <h2 className="vf-lib-gh">{group.label}<span>{group.cards.length}</span></h2>
          <ul className="vf-lib-grid">
            {group.cards.map((card) => <LibraryCard key={card.key} card={card} onDelete={remove} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}
