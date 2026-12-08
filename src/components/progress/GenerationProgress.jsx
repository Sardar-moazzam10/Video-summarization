import React from 'react';
import { LEAVE_PAGE_NOTE } from '../../utils/activeJob.js';
import { PROGRESS_STEPS, typicalWaitText } from '../../utils/progressState.js';
import './generation-progress.css';

const R = 62;
const CIRC = 2 * Math.PI * R;

/**
 * The waiting screen for a summary job. `stepIndex` is the furthest step reached
 * (-1 while the job is still waiting to start); `message` is the backend's own detail line.
 */
export default function GenerationProgress({
  percent, stepIndex, queued, message, topic, onBack, typicalSecondsRange,
  title = 'Creating your summary', backLabel = 'Back to search',
}) {
  const current = PROGRESS_STEPS[stepIndex];
  const waiting = queued || !current;
  const headline = waiting ? 'Waiting to start' : current.label;

  return (
    <section className="vf-gen" aria-labelledby="vf-gen-title">
      <header className="vf-gen-head">
        <div>
          <h1 id="vf-gen-title">{title}</h1>
          <p>{topic ? <>Topic: <b>“{topic}”</b> · </> : null}{LEAVE_PAGE_NOTE}</p>
        </div>
        <button type="button" className="vf-gen-back" onClick={onBack}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></svg>
          {backLabel}
        </button>
      </header>

      <div className="vf-gen-grid">
        <div className="vf-gen-card vf-gen-now">
          <div className="vf-gen-ring" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Summary progress">
            <svg viewBox="0 0 140 140" aria-hidden="true">
              <defs>
                <linearGradient id="vf-gen-g" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#58adff" /><stop offset="1" stopColor="#8b5cf6" />
                </linearGradient>
              </defs>
              <circle cx="70" cy="70" r={R} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="9" />
              <circle
                cx="70" cy="70" r={R} fill="none" stroke="url(#vf-gen-g)" strokeWidth="9" strokeLinecap="round"
                strokeDasharray={CIRC} strokeDashoffset={CIRC * (1 - percent / 100)}
              />
            </svg>
            <span>{percent}<small>%</small></span>
          </div>
          <div className="vf-gen-status" aria-live="polite">
            <h2>{headline}</h2>
            {/* While a step runs, the list beside this already names it; only a wait needs explaining. */}
            {waiting && <p>{queued ? 'Another summary is finishing first. Yours starts automatically.' : message}</p>}
            {typicalWaitText(typicalSecondsRange) && <p className="vf-gen-eta">{typicalWaitText(typicalSecondsRange)}</p>}
          </div>
        </div>

        <ol className="vf-gen-card vf-gen-steps" aria-label="Steps">
          {PROGRESS_STEPS.map((step, i) => {
            const state = i < stepIndex ? 'done' : i === stepIndex ? 'now' : 'todo';
            return (
              <li key={step.key} className={`vf-gen-step is-${state}`} aria-current={state === 'now' ? 'step' : undefined}>
                <i aria-hidden="true">
                  {state === 'done'
                    ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><polyline points="20 6 9 17 4 12" /></svg>
                    : i + 1}
                </i>
                <div>
                  <b>{step.label}</b>
                  <span>{step.hint}</span>
                </div>
                {state === 'now' && <em className="vf-gen-dot" aria-hidden="true" />}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
