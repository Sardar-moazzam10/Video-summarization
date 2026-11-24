import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';
import ShellIcon from '../../shell/ShellIcon.jsx';
import { TYPES, targetFor, timeAgo, toCard } from '../../panel_pages/libraryModel.js';
import '../../panel_pages/library.css';
import './RecentWork.css';

const TYPE_ICON = { merge: 'film', search: 'search', watch: 'play', 'transcript-view': 'doc' };

const storedUsername = () => {
  try { return JSON.parse(localStorage.getItem('user'))?.username || ''; } catch { return ''; }
};

/**
 * The user's own recent work on a page's start screen: real cards (summaries, watched
 * videos, transcripts) and their recent searches, so the page opens on what they made
 * rather than on an empty form. `fallback` is shown to someone who has nothing yet.
 */
export default function RecentWork({
  title, types, origin, includeUnlabelled = false, limit = 6, onPickSearch, examples = [], fallback = null,
  looseTitle, looseTypes,
}) {
  const [rows, setRows] = useState(null); // null while loading
  const username = useMemo(storedUsername, []);

  useEffect(() => {
    if (!username) { setRows([]); return undefined; }
    const controller = new AbortController();
    authenticatedFetch(`${API_BASE_URL}/api/v1/auth/user-history/${username}`, { signal: controller.signal })
      .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((data) => setRows(Array.isArray(data) ? data : []))
      .catch((err) => {
        if (controller.signal.aborted) return;
        // The page works without this row; it just opens on the fallback.
        console.error('Could not load recent work:', err);
        setRows([]);
      });
    return () => controller.abort();
  }, [username]);

  // `origin` narrows the row to work started on this page. Items saved before origins were
  // recorded carry none; a page may claim those with `includeUnlabelled`.
  const fromHere = useMemo(
    () => (r) => !origin || r.origin === origin || (includeUnlabelled && !r.origin),
    [origin, includeUnlabelled]
  );
  const own = useMemo(
    () => (rows || []).filter((r) => types.includes(r.type) && fromHere(r)).map(toCard).filter((c) => targetFor(c.raw)).slice(0, limit),
    [rows, types, limit, fromHere]
  );
  // Nothing made on this page yet: show the user's other recent work (under its own,
  // honest heading) rather than an empty page.
  const loose = useMemo(
    () => (looseTitle && own.length === 0
      ? (rows || []).filter((r) => (looseTypes || types).includes(r.type)).map(toCard).filter((c) => targetFor(c.raw)).slice(0, limit)
      : []),
    [rows, types, looseTypes, looseTitle, limit, own.length]
  );
  const cards = own.length > 0 ? own : loose;
  const heading = own.length > 0 ? title : looseTitle;
  const searches = useMemo(() => {
    if (!onPickSearch) return [];
    const seen = new Set();
    return (rows || [])
      .filter((r) => r.type === 'search' && r.query && fromHere(r) && !seen.has(r.query.toLowerCase()) && seen.add(r.query.toLowerCase()))
      .map((r) => r.query)
      .slice(0, 6);
  }, [rows, onPickSearch, fromHere]);

  // Placeholders while the history loads, so the space is not blank and then jumps.
  if (rows === null) {
    return (
      <section className="vf-recent" aria-hidden="true">
        <ul className="vf-lib-grid vf-recent-grid">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="vf-lib-card vf-lib-card--skel"><div className="vf-lib-media" /><div className="vf-lib-body"><span /><span /></div></li>
          ))}
        </ul>
      </section>
    );
  }

  // One row of suggestions: the user's own searches, or examples until they have some.
  const ownSearches = searches.length > 0;
  const chips = ownSearches ? searches : (onPickSearch ? examples : []);
  const chipRow = chips.length > 0 && (
    <div className="vf-recent-searches">
      <span>{ownSearches ? 'Search again' : 'Try one'}</span>
      {chips.map((q) => (
        <button key={q} type="button" onClick={() => onPickSearch(q)}>
          {ownSearches && <ShellIcon name="retry" size={14} />}{q}
        </button>
      ))}
    </div>
  );

  if (cards.length === 0) {
    return (chipRow || fallback) ? <section className="vf-recent" aria-label={title}>{chipRow}{fallback}</section> : null;
  }

  return (
    <section className="vf-recent" aria-label={title}>
      {chipRow}

      {cards.length > 0 && (
        <>
          <div className="vf-recent-head">
            <h2>{heading}</h2>
            <Link to="/history">View all<ShellIcon name="arrow" size={14} /></Link>
          </div>
          <ul className="vf-lib-grid vf-recent-grid">
            {cards.map((card) => {
              const target = targetFor(card.raw);
              return (
                <li key={card.key} className="vf-lib-card">
                  <Link className="vf-lib-open" to={target.to} state={target.state} aria-label={`Open ${card.title}`}>
                    <div className="vf-lib-media">
                      {card.thumbs.length ? (
                        <div className={`vf-lib-thumbs vf-lib-thumbs--${card.thumbs.length}`} aria-hidden="true">
                          {card.thumbs.map((src) => <img key={src} src={src} alt="" loading="lazy" />)}
                        </div>
                      ) : (
                        <div className={`vf-lib-ph vf-lib-ph--${card.type}`} aria-hidden="true"><ShellIcon name={TYPE_ICON[card.type]} size={34} /></div>
                      )}
                      <span className={`vf-lib-tag vf-lib-tag--${card.type}`}>{TYPES[card.type].label}</span>
                    </div>
                    <div className="vf-lib-body">
                      <h3 className="vf-lib-title">{card.title}</h3>
                      <p className="vf-lib-meta">{card.meta} · {timeAgo(card.timestamp)}</p>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
