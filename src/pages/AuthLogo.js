import React from 'react';
import { Link } from 'react-router-dom';

/** The brand mark on the sign-in cards. These pages have no top bar, so it is also the way back to the site. */
export default function AuthLogo() {
  return (
    <Link to="/" className="auth-logo" aria-label="VidFusion home">
      <img src={`${process.env.PUBLIC_URL}/video_summarizer_icon.png`} alt="" className="auth-logo-img" />
      <span className="auth-logo-text">VidFusion</span>
    </Link>
  );
}
