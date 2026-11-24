import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import useDialogA11y from '../utils/useDialogA11y.js';
import ShellIcon from './ShellIcon.jsx';

/** Ctrl/⌘+K "jump to" list. `items` are { key, label, icon, run }. */
export default function CommandPalette({ open, onClose, items }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const panelRef = useDialogA11y(open, onClose);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((it) => it.label.toLowerCase().includes(q)) : items;
  }, [items, query]);

  useEffect(() => { if (open) { setQuery(''); setIndex(0); } }, [open]);
  useEffect(() => { setIndex(0); }, [query]);

  if (!open) return null;

  const choose = (it) => { onClose(); it.run(); };
  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, matches.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && matches[index]) { e.preventDefault(); choose(matches[index]); }
  };

  return createPortal(
    <div className="vfs-pal" onClick={onClose}>
      <div
        className="vfs-pal-box"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Jump to"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <input
          className="vfs-pal-input"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Jump to a page…"
          aria-label="Jump to a page"
          role="combobox"
          aria-expanded="true"
          aria-controls="vfs-pal-list"
          aria-activedescendant={matches[index] ? `vfs-pal-${matches[index].key}` : undefined}
        />
        <ul className="vfs-pal-list" id="vfs-pal-list" role="listbox">
          {matches.length === 0 && <li className="vfs-pal-empty">No matching pages</li>}
          {matches.map((it, i) => (
            <li
              key={it.key}
              id={`vfs-pal-${it.key}`}
              role="option"
              aria-selected={i === index}
              className={`vfs-pal-item${i === index ? ' is-on' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => choose(it)}
            >
              <ShellIcon name={it.icon} />
              <span>{it.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body
  );
}
