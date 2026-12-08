import React, { useState, useEffect, useRef } from 'react';
import { API_BASE_URL, authenticatedFetch } from '../../config/api.js';
import { loadChatHistory, saveChatHistory } from '../../utils/chatHistory.js';
import './chat.css';

const fmtClock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Earlier questions and the moments they were answered with, so a follow-up like
// "why?" or "tell me more" is understood. The server caps this at 6 turns.
export const conversationTurns = (messages) => {
  const turns = [];
  messages.forEach((message, index) => {
    if (message.sender !== 'user') return;
    const reply = messages[index + 1];
    const cited = reply?.sender === 'assistant' ? (reply.citations || []) : [];
    turns.push({
      question: String(message.text).slice(0, 500),
      cited_seconds: cited.map((c) => c.timestamp_seconds).filter(Number.isFinite).slice(0, 6),
    });
  });
  return turns.slice(-6);
};

export default function VideoChatPanel({ mergeId, onSeek }) {
  const [messages, setMessages] = useState(() => loadChatHistory(mergeId));
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const messagesRef = useRef(null);
  const inputRef = useRef(null);

  // Fetch dynamic suggestions on mount
  useEffect(() => {
    let alive = true;
    if (!mergeId) return;

    const fetchSuggestions = async () => {
      try {
        const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/chat/${mergeId}/suggestions`);
        if (res.ok) {
          const data = await res.json();
          if (alive && data.suggestions) {
            setSuggestions(data.suggestions);
          }
        }
      } catch (_) {
        // Fallback default suggestions
        if (alive) {
          setSuggestions([
            'What is the core conclusion of this video?',
            'Where are the practical examples or formulas explained?',
            'What are the key points of debate or disagreement?',
          ]);
        }
      }
    };

    fetchSuggestions();
    return () => { alive = false; };
  }, [mergeId]);

  useEffect(() => {
    saveChatHistory(mergeId, messages);
  }, [mergeId, messages]);

  // Scroll the thread itself (not the page) to the newest message.
  useEffect(() => {
    const el = messagesRef.current;
    if (el && messages.length > 0) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  // Grow the textarea with its content (up to 4 lines).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, el.scrollHeight)}px`;
  }, [input]);

  const handleSend = async (queryText) => {
    const textToSend = (queryText || input).trim();
    if (!textToSend || loading) return;

    const userMessage = {
      id: Date.now(),
      sender: 'user',
      text: textToSend,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setLoading(true);

    try {
      const res = await authenticatedFetch(`${API_BASE_URL}/api/v1/chat/${mergeId}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: textToSend, history: conversationTurns(messages) }),
      });

      if (!res.ok) {
        throw new Error('Failed to get answer');
      }

      const data = await res.json();
      const botMessage = {
        id: Date.now() + 1,
        sender: 'assistant',
        text: data.answer,
        citations: data.citations || [],
        found: data.found,
        confidence: data.confidence,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      setMessages((prev) => [...prev, botMessage]);
    } catch (err) {
      console.error('Chat answer failed:', err);
      const errorMessage = {
        id: Date.now() + 1,
        sender: 'assistant',
        text: "Sorry, I couldn't answer that. Please try again.",
        citations: [],
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const clearChat = () => setMessages([]);
  const shownSuggestions = suggestions.slice(0, 4);
  const suggestionButtons = (cls) => shownSuggestions.map((q, idx) => (
    <button key={idx} type="button" className={cls} onClick={() => handleSend(q)} disabled={loading}>{q}</button>
  ));

  return (
    <section className="vc" aria-label="Ask the video">
      <div className="vc-head">
        <div className="vc-ttl">
          <div className="vc-av" aria-hidden="true">✦</div>
          <div style={{ minWidth: 0 }}>
            <h3>Ask VidFusion</h3>
            <small>Answers come only from the transcript · saved on this device</small>
          </div>
        </div>
        {messages.length > 0 && <button type="button" className="vc-btn" onClick={clearChat}>Clear chat</button>}
      </div>

      <div className="vc-msgs" ref={messagesRef} role="log" aria-live="polite" aria-label="Conversation">
        {messages.length === 0 && !loading ? (
          <div className="vc-empty">
            <div className="vc-orb" aria-hidden="true">💬</div>
            <h4>Ask anything about this video</h4>
            <p>Get an answer taken straight from the transcript, with the exact moment to jump to.</p>
            {shownSuggestions.length > 0 && <div className="vc-chips">{suggestionButtons('vc-chip')}</div>}
          </div>
        ) : (
          messages.map((m) => (
            m.sender === 'user' ? (
              <div key={m.id} className="vc-row me">
                <div>
                  <div className="vc-bub">{m.text}</div>
                  <div className="vc-ts">{m.timestamp}</div>
                </div>
              </div>
            ) : (
              <div key={m.id} className="vc-row bot">
                <div className="vc-ava" aria-hidden="true">✦</div>
                <div>
                  <div className="vc-bub">
                    {m.found === false ? (
                      <div className="vc-nf">
                        <span className="vc-nfi" aria-hidden="true">🔎</span>
                        <div>
                          <p>{m.text}</p>
                          <small>Try asking about something the speaker discusses.</small>
                        </div>
                      </div>
                    ) : (
                      <>
                        {m.confidence && m.found !== undefined && (
                          <span className={`vc-conf ${m.confidence === 'high' ? 'high' : 'med'}`}>● {m.confidence === 'high' ? 'Clearly said in the video' : 'Partly said in the video'}</span>
                        )}
                        <p className="vc-ans">{m.text}</p>
                        {m.citations && m.citations.map((c, i) => (
                          <div key={i} className="vc-src">
                            <div className="vc-th" aria-hidden="true"><span>▶</span></div>
                            <div className="vc-meta">
                              <span className="vc-t">{c.video_title}</span>
                              {c.snippet && <q>{c.snippet}</q>}
                              <span className="vc-links">
                                {/* Only a moment kept in the highlight video can be played here;
                                    the YouTube link below covers the rest. */}
                                {onSeek && c.highlight_seconds !== undefined && c.highlight_seconds !== null && (
                                  <>
                                    <button
                                      type="button"
                                      className="vc-jump"
                                      onClick={() => onSeek(c.highlight_seconds)}
                                      title={`Seek video to ${fmtClock(c.highlight_seconds)}`}
                                    >
                                      ▶ {fmtClock(c.highlight_seconds)}
                                    </button>
                                    <span className="vc-jl">Jump to this moment</span>
                                  </>
                                )}
                                {c.video_id && (
                                  <a
                                    href={`https://www.youtube.com/watch?v=${c.video_id}&t=${Math.floor(c.timestamp_seconds)}s`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="vc-yt"
                                    title={`Open on YouTube at ${c.timestamp_label}`}
                                  >
                                    {c.timestamp_label} on YouTube ↗
                                  </a>
                                )}
                              </span>
                            </div>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                  <div className="vc-ts">{m.timestamp}</div>
                </div>
              </div>
            )
          ))
        )}

        {loading && (
          <div className="vc-row bot">
            <div className="vc-ava" aria-hidden="true">✦</div>
            <div className="vc-bub"><span className="vc-dots" aria-hidden="true"><i /><i /><i /></span> <span className="vc-scan">Scanning video evidence…</span></div>
          </div>
        )}
      </div>

      <div className="vc-dock">
        {messages.length > 0 && shownSuggestions.length > 0 && (
          <div className="vc-quick" aria-label="Suggested questions">{suggestionButtons('vc-chip')}</div>
        )}
        <div className="vc-compose">
          <div className="vc-field">
            <textarea
              ref={inputRef}
              rows={1}
              maxLength={500}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask about this video…"
              aria-label="Ask a question about this video"
              disabled={loading}
            />
          </div>
          <button
            type="button"
            className="vc-send"
            onClick={() => handleSend()}
            disabled={!input.trim() || loading}
          >
            <span aria-hidden="true">➤</span><span className="vc-sendtxt">Send</span>
          </button>
        </div>
        <div className="vc-hint"><span className="vc-kbd">Enter to send · Shift+Enter for a new line</span><span>{input.length} / 500</span></div>
      </div>
    </section>
  );
}
