import React from 'react';
import { Link, NavLink } from 'react-router-dom';
import { currentUser } from '../../utils/session.js';
import './site.css';

const LOGO = `${process.env.PUBLIC_URL}/video_summarizer_icon.png`;

/** Top bar for visitors on About and Contact. */
export default function PublicHeader() {
  const signedIn = Boolean(currentUser());
  return (
    <header className="vf-pub-head">
      <div className="vf-pub-in">
        <Link to="/" className="vf-pub-brand"><img src={LOGO} alt="" />VidFusion</Link>
        <nav className="vf-pub-links" aria-label="Site">
          <NavLink to="/about">About</NavLink>
          <NavLink to="/contact">Contact</NavLink>
        </nav>
        <div className="vf-pub-actions">
          {signedIn ? (
            <Link to="/search-by-title" className="vf-pub-btn vf-pub-btn--pri">Dashboard</Link>
          ) : (
            <Link to="/signup" className="vf-pub-btn vf-pub-btn--pri">Get started</Link>
          )}
        </div>
      </div>
    </header>
  );
}
