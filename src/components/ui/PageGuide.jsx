import React, { useState } from 'react';
import ShellIcon from '../../shell/ShellIcon.jsx';
import './PageGuide.css';

const KEY = (id) => `vf-guide-hidden:${id}`;

function readHidden(id) {
  try { return window.localStorage.getItem(KEY(id)) === '1'; } catch { return false; }
}

// "What this page does and how": a row of cards at the top of a page's start state.
// Collapsible so repeat users can reclaim the space; the choice is remembered per page.
export default function PageGuide({ id, title = 'How it works', steps, outcome, numbered = true }) {
  const [hidden, setHidden] = useState(() => readHidden(id));

  const toggle = () => {
    const next = !hidden;
    setHidden(next);
    try { window.localStorage.setItem(KEY(id), next ? '1' : '0'); } catch { /* per-viewer convenience only */ }
  };

  return (
    <section className="vf-guide" aria-label={title}>
      <div className="vf-guide-head">
        <h2>{title}</h2>
        <button type="button" className="vf-guide-toggle" aria-expanded={!hidden} onClick={toggle}>
          {hidden ? 'Show guide' : 'Hide guide'}
        </button>
      </div>
      {!hidden && (
        <>
          <ol className="vf-guide-steps">
            {steps.map((s, i) => (
              <li key={s.title}>
                <span className="vf-guide-ic"><ShellIcon name={s.icon} size={22} /></span>
                <div>
                  {numbered && <small>Step {i + 1}</small>}
                  <b>{s.title}</b>
                  <span>{s.text}</span>
                </div>
              </li>
            ))}
          </ol>
          {outcome && <p className="vf-guide-out"><ShellIcon name="film" size={16} /><span><b>You get:</b> {outcome}</span></p>}
        </>
      )}
    </section>
  );
}
