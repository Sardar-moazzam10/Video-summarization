import React, { useEffect, useState } from 'react';
import { fetchRecommended } from '../../youtubeApi.js';
import { thumbUrl } from '../../panel_pages/libraryModel.js';
import '../../panel_pages/library.css';
import './RecentWork.css';

/**
 * Keywords worth scanning, as cards: the user's own recent keywords first, then
 * suggestions. Each card runs that keyword search. Renders nothing if none could be loaded.
 */
export default function KeywordIdeas({ onPick }) {
  const [ideas, setIdeas] = useState(null); // null while loading

  useEffect(() => {
    let alive = true;
    fetchRecommended('keyword').then((data) => { if (alive) setIdeas(data?.keywords || []); });
    return () => { alive = false; };
  }, []);

  if (ideas === null) {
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
  if (ideas.length === 0) return null;

  return (
    <section className="vf-recent" aria-label="Keywords to try">
      <div className="vf-recent-head"><h2>Keywords to try</h2></div>
      <ul className="vf-lib-grid vf-recent-grid">
        {ideas.map((idea) => (
          <li key={idea.keyword} className="vf-lib-card">
            <button type="button" className="vf-lib-open vf-lib-open--btn" onClick={() => onPick(idea.keyword)} aria-label={`Search inside videos for ${idea.keyword}`}>
              <div className="vf-lib-media">
                {thumbUrl(idea.video_id) && (
                  <div className="vf-lib-thumbs" aria-hidden="true"><img src={thumbUrl(idea.video_id)} alt="" loading="lazy" /></div>
                )}
                <span className="vf-lib-tag vf-lib-tag--search">{idea.own ? 'You searched' : 'Suggested'}</span>
              </div>
              <div className="vf-lib-body">
                <h3 className="vf-lib-title">{idea.keyword}</h3>
                <p className="vf-lib-meta">Find where it is spoken</p>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
