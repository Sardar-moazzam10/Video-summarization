import React, { useEffect, useRef, useState } from 'react';
import './keyword-search.css';

const SearchBar = ({ onSearch, onClear, placeholder = 'Search YouTube videos…', initialQuery = '', busy = false }) => {
  const [query, setQuery] = useState(initialQuery);
  const inputRef = useRef(null);

  // A search started elsewhere (an example chip, a restored session) must show in the box.
  useEffect(() => { setQuery(initialQuery); }, [initialQuery]);

  const handleSearch = () => {
    const trimmed = query.trim();
    if (trimmed) onSearch(trimmed);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') handleSearch();
    if (e.key === 'Escape') { setQuery(''); onClear?.(); inputRef.current?.blur(); }
  };

  const handleClear = () => {
    setQuery('');
    onClear?.();
    inputRef.current?.focus();
  };

  return (
    <div className="vf-kw-search" role="search">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
      </svg>
      <input
        ref={inputRef}
        type="text"
        className="sb-input"
        aria-label="Search videos"
        placeholder={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleKeyDown}
        enterKeyHint="search"
      />
      {query && (
        <button type="button" className="vf-kw-x" aria-label="Clear search" onClick={handleClear}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
      <button type="button" className="vf-kw-go" onClick={handleSearch} disabled={busy}>
        {busy ? <span className="vf-sr-spin" aria-label="Searching" /> : 'Search'}
      </button>
    </div>
  );
};

export default SearchBar;
