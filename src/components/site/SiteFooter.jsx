import React from 'react';
import { Link } from 'react-router-dom';
import './site.css';

const LOGO = `${process.env.PUBLIC_URL}/video_summarizer_icon.png`;

/** The one footer for every page except the landing page, which has its own. */
export default function SiteFooter() {
  return (
    <footer className="vf-foot">
      <div className="vf-foot-in">
        <Link to="/" className="vf-foot-brand"><img src={LOGO} alt="" />VidFusion</Link>
        <nav className="vf-foot-links" aria-label="Footer">
          <Link to="/about">About</Link>
          <Link to="/contact">Contact</Link>
        </nav>
        <span className="vf-foot-copy">© 2026 VidFusion</span>
      </div>
    </footer>
  );
}
