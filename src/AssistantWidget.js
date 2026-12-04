import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useMatch } from 'react-router-dom';

import { currentUser } from './utils/session.js';
import { getSourceLimit } from './utils/sourceSelection.js';
import { parseIntent, readPicks, DURATIONS } from './agent/parseIntent.js';
import { searchVideos, startSummary, startReel, askVideo, REEL_SUMMARY_MINUTES } from './agent/agentActions.js';
import './AssistantWidget.css';

// =====================================================
// KNOWLEDGE BASE — full, accurate, no Gemini references
// =====================================================

export const INITIAL_OPTIONS = [
  "What does VidFusion do?",
  "How do I get started?",
  "What output durations are available?",
  "How does the processing work?",
];

export const KNOWLEDGE_BASE = {

  // ── OVERVIEW ──────────────────────────────────────
  "What does VidFusion do?": {
    answer:
      "VidFusion turns long YouTube videos into short, usable results. You search for videos, pick 1 to 5 of them, choose a length, and get:\n\n• A written summary with key points, chapters and quotes\n• A highlight video made from clips of the original videos\n• Answers to your questions about the video (the Ask the video tab)\n• Downloads such as TXT, PDF, video and audio, when the source allows them\n\nYou can also cut a vertical reel from a video on the Reels page.",
    followUps: [
      "How do I get started?",
      "What output durations are available?",
      "How do I make a reel?",
    ],
  },

  // ── GETTING STARTED ───────────────────────────────
  "How do I get started?": {
    answer:
      "Here is the step-by-step flow:\n\n**1. Create an account** → go to /signup and fill in name, email, username and password\n**2. Verify your email** → enter the 6-digit code at /verify-code\n**3. Log in** → you land on the Search page\n**4. Find videos** → use **Search**, **Keyword search** or **Discover** in the sidebar\n**5. Select your videos** → click a video card to select it; the selection bar shows how many you can combine\n**6. Choose a length** → 5, 10, 15, 20 or 30 minutes\n**7. Click Summarize** → progress is shown live\n**8. Get results** → summary, key points, chapters, quotes, highlight video and Ask the video",
    followUps: [
      "How do I find videos?",
      "What output durations are available?",
      "How does the processing work?",
    ],
  },

  // ── FINDING VIDEOS ────────────────────────────────
  "How do I find videos?": {
    answer:
      "There are three ways to find videos, all in the sidebar:\n\n**Search** — type a title or topic, for example \"Lex Fridman podcast AI\", and click a card to select it.\n\n**Keyword search** — enter keywords and the summary is focused on them.\n\n**Discover** — browse recommended videos and topics.\n\nAll of them lead to the same step: pick your videos, choose a length, click Summarize.",
    followUps: [
      "What output durations are available?",
      "When should I select multiple videos?",
      "How do I make a reel?",
    ],
  },

  "When should I select multiple videos?": {
    answer:
      "Select multiple videos when:\n\n• You found 3–4 podcasts on the same topic and want **one unified summary** instead of watching all of them\n• You want to **compare two speakers' perspectives** — the fusion engine merges and deduplicates their content\n• A series has multiple parts — summarize all parts together\n• You want a **topic overview** from several sources at once\n\nVidFusion can combine several videos at once; the selection bar shows the limit. The fusion engine identifies overlapping topics and builds a single coherent narrative.",
    followUps: [
      "What output durations are available?",
      "How does the processing work?",
      "What features are on the results page?",
    ],
  },

  // ── OUTPUT DURATIONS ──────────────────────────────
  "What output durations are available?": {
    answer:
      "You can choose one of five lengths:\n\n**5 min — Quick Highlights**: key highlights only\n**10 min — Key Concepts**: main ideas with context\n**15 min — Balanced Summary**: complete, with examples\n**20 min — Detailed Summary**: comprehensive analysis\n**30 min — Comprehensive Summary**: the longest, with the fullest coverage\n\nA source video has to be longer than the length you pick.",
    followUps: [
      "How does the processing work?",
      "What features are on the results page?",
      "How does the highlight video work?",
    ],
  },

  // ── PROCESSING STAGES ─────────────────────────────
  "How does the processing work?": {
    answer:
      "After you click Summarize, the page shows live progress in four steps:\n\n**1. Reading the transcripts** — captions for every source\n**2. Understanding the content** — topics and structure\n**3. Selecting the best moments** — key concepts and clips\n**4. Creating the video and summary** — highlight video, chapters and takeaways\n\nYou can leave the page and come back; the job keeps running in the background.",
    followUps: [
      "How long does processing take?",
      "What features are on the results page?",
      "How does the highlight video work?",
    ],
  },

  "How long does processing take?": {
    answer:
      "It depends on how long the source videos are, the length you chose, and how busy the server is. Short videos finish sooner than long podcasts, and videos that need speech recovery take longer.\n\nYou can leave the page and come back. The job keeps running, and finished work is in your Library.",
    followUps: [
      "What features are on the results page?",
      "How does the highlight video work?",
      "Can I chat with the video?",
    ],
  },

  // ── RESULTS PAGE ──────────────────────────────────
  "What features are on the results page?": {
    answer:
      "When processing finishes, the result page has tabs:\n\n**Summary** — the written summary\n**Key points** — takeaways and action steps\n**Chapters** — the video split into sections\n**Quotes** — notable lines from the video\n**Ask the video** — ask questions and get answers with timestamps\n**Quality & rights** — how the result was checked and what the source allows\n\nYou also get the highlight video and an Export menu.",
    followUps: [
      "How does the highlight video work?",
      "Can I chat with the video?",
      "What can I download?",
    ],
  },

  // ── HIGHLIGHT VIDEO ───────────────────────────────
  "How does the highlight video work?": {
    answer:
      "The highlight video is built from clips of the original videos:\n\n**1. Choosing clips** — transcript segments are ranked against the summary and the best ones are kept\n**2. Trimming** — each clip is cut at its exact start and end\n**3. Original audio** — the clips keep the original speakers' voices\n**4. Joining** — the clips are combined in order into one video",
    followUps: [
      "Can I chat with the video?",
      "What can I download?",
      "What AI models are used?",
    ],
  },

  // ── AI CHAT ───────────────────────────────────────
  "Can I chat with the video?": {
    answer:
      "Yes. Open a finished result and choose the **Ask the video** tab. Ask a question and the answer is built from real passages of the video's transcript, with timestamps you can click to jump to that moment. It also follows your earlier questions in the same chat.",
    followUps: [
      "What AI models are used?",
      "What can I download?",
      "How do I view the raw transcript?",
    ],
  },

  // ── REELS ─────────────────────────────────────────
  "How do I make a reel?": {
    answer: "Open **Reels** in the sidebar (/reels). There are two ways:\n\n• **Search a video** on that page and click **Get reels**. VidFusion finds its strongest moments and opens them in the reel studio.\n• **Pick a summary you already made** from \"Make a reel from a summary\".\n\nIn the studio you choose a moment and render a vertical short for Shorts, Reels or TikTok. Finished reels are saved under **My reels**. The video must be longer than 5 minutes.",
    followUps: [
      "How do I find videos?",
      "What can I download?",
      "What does VidFusion do?",
    ],
  },

  // ── DOWNLOADS ─────────────────────────────────────
  "What can I download?": {
    answer:
      "Use the **Export** menu on the result page:\n\n• **Download TXT** — the plain text summary\n• **Download PDF** — a formatted document\n• **Download Video** — the highlight video (.mp4)\n• **Download Audio** — the audio (.mp3)\n\nSome sources do not allow media downloads. The menu then shows \"Media files locked\", and the Quality & rights tab explains why.",
    followUps: [
      "How do I view the raw transcript?",
      "What is in my account history?",
      "What does VidFusion do?",
    ],
  },

  // ── TRANSCRIPT VIEWER ─────────────────────────────
  "How do I view the raw transcript?": {
    answer:
      "Go to **Transcripts** in the sidebar (or directly to /transcript-viewer).\n\nYou'll see the word-for-word transcript of any YouTube video with timestamps. Use this when:\n• You want to read the original content yourself\n• You want to find the exact quote and timestamp\n• You want to verify the summary is accurate\n\nYou can also go to /transcript-viewer/{videoId} to jump directly to a specific video's transcript.",
    followUps: [
      "What is in my account history?",
      "How do I manage my account?",
      "Can I chat with the video?",
    ],
  },

  // ── USER PANEL ────────────────────────────────────
  "What is in my account history?": {
    answer:
      "Your history page (/history) tracks everything you do on VidFusion:\n\n• **Summaries** — every merge/summarization job you ran (click to reopen results)\n• **Searches** — every query you typed in the Search page\n• **Watched** — videos you opened in the video player\n• **Transcripts** — transcripts you viewed\n\nAll entries are clickable — summaries reopen the results, searches re-run the query. You can also clear your history from this page.",
    followUps: [
      "How do I manage my account?",
      "How do I change my password?",
      "What does VidFusion do?",
    ],
  },

  "How do I manage my account?": {
    answer:
      "Use the sidebar: **Settings** for your account and password, **Library** for your work.\n\n**Settings → Account (/account-info)**\n• View and update your name and email\n• See your account creation date\n\n**Settings → Security (/security)**\n• Change your password (requires current password to confirm)\n\n**Library (/history)**\n• All your searches, summaries, watched videos, and transcript views\n• Filter by type; click any entry to revisit it",
    followUps: [
      "How do I change my password?",
      "What is in my account history?",
      "How do I get started?",
    ],
  },

  "How do I change my password?": {
    answer:
      "Go to **Settings → Security** (or /security directly).\n\nEnter your current password, then your new password twice. Click Save. If you forgot your password, use the **Forgot Password** link on the login page:\n\n/forgot-password → enter email → receive 6-digit code → /verify-code → /reset-password → done.",
    followUps: [
      "How do I manage my account?",
      "How do I get started?",
      "What does VidFusion do?",
    ],
  },

  // ── AI MODELS ─────────────────────────────────────
  "What AI models are used?": {
    answer:
      "VidFusion combines AI models with local text analysis:\n\n**DistilBART** — creates concise written summaries\n**BGE embeddings** — support semantic understanding and relevance ranking\n**FAISS** — indexes transcript segments for similarity search\n**Whisper** — transcribes speech and recovers non-English audio as English\n**NLLB-200** — an additional translation fallback for supported languages\n**CLIP ViT-B/16** — scores video frames for visual relevance\n**TF-IDF** — helps identify key ideas and prepare summary details",
    followUps: [
      "How does the processing work?",
      "How does the highlight video work?",
      "Can I chat with the video?",
    ],
  },

  // ── TROUBLESHOOTING ───────────────────────────────
  "What if the video fails or gets stuck?": {
    answer:
      "A few common situations:\n\n**Stuck at a stage for 10+ min** — the job has a timeout system. If a stage (such as transcript recovery or video download) times out, it can fall back and continue.\n\n**'Something went wrong' banner** — the summary and audio may still be available even if video rendering failed.\n\n**Stuck during video generation** — this may mean a source download or rendering step timed out. Try a shorter or different video.\n\n**Non-English video** — VidFusion detects the transcript language and uses Whisper for multilingual recovery. If recovery is unavailable, the result may be limited.",
    followUps: [
      "How long does processing take?",
      "What features are on the results page?",
      "How do I get started?",
    ],
  },
};

const AGENT_WELCOME =
  "Hi! I can do the work for you. Try:\n\n• **search** neural networks\n• **keyword search** python, decorators\n• then **summarize 1 and 2 in 10 min**, or **make a reel from 3**\n\nI always ask before starting anything.";

const AGENT_HELP =
  "I can search videos, search by keywords, summarize the ones you pick, and make a reel from one. Start with “search <topic>”. For questions about the app, tap one of the suggestions below.";

const DEFAULT_MINUTES = 10;

const clock = (seconds) => {
  const s = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};

const WELCOME_MESSAGE =
  "Hey! I'm your VidFusion assistant. I can help you learn about every feature of the platform and guide you step by step. What would you like to know?";


// ── RENDER HELPERS ───────────────────────────────────

function renderBotText(text) {
  return text.split('\n').map((line, lineIdx) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    const rendered = parts.map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={i}>{part.slice(2, -2)}</strong>;
      }
      return <span key={i}>{part}</span>;
    });
    return (
      <React.Fragment key={lineIdx}>
        {rendered}
        {lineIdx < text.split('\n').length - 1 && <br />}
      </React.Fragment>
    );
  });
}

// =====================================================
// COMPONENT
// =====================================================

const AssistantWidget = () => {
  const [isOpen, setIsOpen]          = useState(false);
  const [messages, setMessages]      = useState([]);
  const [isTyping, setIsTyping]      = useState(false);
  const [currentOptions, setOptions] = useState(INITIAL_OPTIONS);
  const [hasOpened, setHasOpened]    = useState(false);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [signedIn, setSignedIn]      = useState(false);
  const [input, setInput]            = useState('');
  const [results, setResults]        = useState(null); // { mode, term, items } of the latest search
  const [pending, setPending]        = useState(null); // an action waiting for the user's Confirm
  const [working, setWorking]        = useState(false);

  const navigate = useNavigate();
  // The summary page that is open now: the only video the assistant can be asked about.
  const jobId = useMatch('/merged-player/:mergeId')?.params.mergeId || null;
  const askHistory = useRef({ jobId: null, turns: [] });
  const messagesEndRef = useRef(null);
  const busyRef = useRef(false);   // blocks a second start while one is in flight
  const inputRef = useRef(null);
  const fabRef = useRef(null);

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isTyping, pending]);

  // Typing is the first thing a keyboard user does after opening, and again after each reply.
  // A disabled input drops focus, so it is given back when the assistant is ready.
  useEffect(() => {
    if (isOpen && signedIn && !working) inputRef.current?.focus();
  }, [isOpen, signedIn, working]);

  const handlePanelKey = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (isFullscreen) setIsFullscreen(false);
    else handleClose();
  };

  const handleOpen = () => {
    const user = currentUser();
    setSignedIn(Boolean(user));
    setIsOpen(true);
    if (!hasOpened) {
      setHasOpened(true);
      setMessages([{ role: 'bot', text: user ? AGENT_WELCOME : WELCOME_MESSAGE }]);
      setOptions(INITIAL_OPTIONS);
    }
  };

  const handleClose = () => {
    setIsOpen(false);
    fabRef.current?.focus();
  };

  const handleQuickReply = (question) => {
    const entry = KNOWLEDGE_BASE[question];
    if (!entry || busyRef.current) return;
    setMessages(prev => [...prev, { role: 'user', text: question }]);
    setOptions([]);
    setIsTyping(true);
    // Held busy for the short typing delay so a search sent meanwhile is not overwritten by this reply.
    busyRef.current = true;
    setWorking(true);
    const delay = 500 + Math.random() * 400;
    setTimeout(() => {
      busyRef.current = false;
      setWorking(false);
      setIsTyping(false);
      setMessages(prev => [...prev, { role: 'bot', text: entry.answer }]);
      setOptions(entry.followUps || []);
    }, delay);
  };

  const say = (message) => setMessages((prev) => [...prev, message]);

  const runSearch = async (mode, term) => {
    // Locked while it runs, so a Confirm card can never be built from a list that is about to be replaced.
    busyRef.current = true;
    setWorking(true);
    setPending(null);
    setOptions([]);
    setIsTyping(true);
    try {
      const items = await searchVideos(term);
      if (!items.length) {
        say({ role: 'bot', text: `I found no videos for “${term}”. Try different words.` });
        return;
      }
      const source = { mode, term, items };
      setResults(source);
      say({
        role: 'bot',
        source,
        text: `Here ${items.length === 1 ? 'is the video' : `are ${items.length} videos`} for “${term}”. Say what to do, for example “summarize 1 and 2 in 10 min” or “make a reel from 3”.`,
        results: items,
      });
    } catch (err) {
      console.error('Agent search failed:', err);
      say({ role: 'bot', text: err?.message || 'The search failed. Please try again.' });
    } finally {
      busyRef.current = false;
      setWorking(false);
      setIsTyping(false);
    }
  };

  // Turns a validated request into a Confirm card. Nothing is started here.
  const propose = (intent, source = results) => {
    const items = source?.items || [];
    const chosen = intent.picks.map((n) => items[n - 1]).filter(Boolean);
    if (chosen.length !== intent.picks.length) {
      say({ role: 'bot', text: 'Those results are no longer on screen. Search again first.' });
      return;
    }
    if (intent.type === 'reel') {
      const [video] = chosen;
      if (video.durationSeconds !== null && video.durationSeconds <= REEL_SUMMARY_MINUTES * 60) {
        say({ role: 'bot', text: `“${video.title}” is too short for a reel. It needs a video longer than ${REEL_SUMMARY_MINUTES} minutes.` });
        return;
      }
      setPending({ kind: 'reel', chosen, minutes: REEL_SUMMARY_MINUTES, source });
    } else {
      setPending({ kind: 'summarize', chosen, minutes: intent.minutes || DEFAULT_MINUTES, source });
    }
    setOptions([]);
  };

  const runAsk = async (question) => {
    if (askHistory.current.jobId !== jobId) askHistory.current = { jobId, turns: [] };
    const turns = askHistory.current.turns;
    const asked = jobId;
    busyRef.current = true;
    setWorking(true);
    setIsTyping(true);
    try {
      const outcome = await askVideo({ jobId: asked, question, history: turns.slice(-6) });
      if (outcome.error) {
        say({ role: 'bot', text: outcome.error });
        return;
      }
      if (askHistory.current.jobId === asked) {
        turns.push({ question, cited_seconds: outcome.citations.map((c) => c?.timestamp_seconds).filter(Number.isFinite).slice(0, 6) });
      }
      // The answer already quotes its passages with their timestamps, so nothing is listed twice.
      say({ role: 'bot', text: outcome.answer });
    } catch (err) {
      console.error('Agent: asking the video failed:', err);
      say({ role: 'bot', text: 'Could not answer that. Please try again.' });
    } finally {
      busyRef.current = false;
      setWorking(false);
      setIsTyping(false);
    }
  };

  const handleSend = async (e) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text || busyRef.current) return;
    setInput('');
    say({ role: 'user', text });

    const intent = parseIntent(text, {
      resultCount: results?.items.length || 0,
      hasJob: Boolean(jobId),
      maxSources: getSourceLimit(results?.mode === 'keywords' ? 'keyword' : 'overall'),
    });
    if (intent.type === 'search') await runSearch('title', intent.query);
    else if (intent.type === 'keywords') await runSearch('keywords', intent.query);
    else if (intent.type === 'summarize' || intent.type === 'reel') propose(intent);
    else if (intent.type === 'clarify') say({ role: 'bot', text: intent.message });
    else if (intent.type === 'ask') await runAsk(intent.question);
    else if (intent.type === 'help') say({ role: 'bot', text: AGENT_HELP });
    else {
      say({ role: 'bot', text: `I didn’t understand that. ${AGENT_HELP}` });
      setOptions(INITIAL_OPTIONS);
    }
  };

  const confirmPending = async () => {
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    const action = pending;
    setPending(null);
    setWorking(true);
    say({ role: 'bot', text: action.kind === 'reel' ? 'Starting your reel…' : 'Starting your summary…' });
    try {
      const videoIds = action.chosen.map((v) => v.id);
      const outcome = action.kind === 'reel'
        ? await startReel({ videoId: videoIds[0], term: action.source.term })
        : await startSummary({ mode: action.source.mode, term: action.source.term, videoIds, minutes: action.minutes });
      if (outcome.error) {
        say({ role: 'bot', text: outcome.error });
        return;
      }
      say({ role: 'bot', text: action.kind === 'reel' ? 'Done. Opening the reel studio.' : 'Started. Opening your summary, which keeps working in the background.' });
      setIsFullscreen(false);
      const keywordQuery = action.kind === 'summarize' && action.source.mode === 'keywords' ? { state: { query: action.source.term } } : undefined;
      setResults(null);
      navigate(action.kind === 'reel' ? `/reels/${outcome.jobId}` : `/merged-player/${outcome.jobId}`, keywordQuery);
    } catch (err) {
      console.error('Agent: starting the job failed:', err);
      say({ role: 'bot', text: 'Could not start. Please try again.' });
    } finally {
      busyRef.current = false;
      setWorking(false);
    }
  };

  const cancelPending = () => {
    setPending(null);
    say({ role: 'bot', text: 'Okay, nothing was started.' });
  };

  // Tapping a row is the same request as typing it, so it goes through the same checks.
  // It uses the list of the message it sits in, so an older list never points at newer results.
  const pickResult = (type, source, n) => {
    if (busyRef.current) return;
    const picked = readPicks(String(n), source.items.length);
    if (picked?.picks) propose({ type, picks: picked.picks, minutes: null }, source);
  };

  return (
    <>
      {/* Chat Panel */}
      {isOpen && (
        <div className={`assistant-panel${isFullscreen ? ' assistant-panel--full' : ''}`} role="dialog" aria-label="VidFusion assistant" data-testid="assistant-panel" onKeyDown={handlePanelKey}>
          {/* Header */}
          <div className="assistant-header">
            <div className="assistant-header-info">
              <h3 className="assistant-header-title">VidFusion</h3>
              <p className="assistant-header-subtitle">Built by Moazzam and Sultan</p>
            </div>
            <div className="assistant-header-actions">
              <button className="assistant-close-btn" onClick={() => setIsFullscreen((v) => !v)} aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  {isFullscreen
                    ? <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                    : <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />}
                </svg>
              </button>
              <button className="assistant-close-btn" onClick={handleClose} aria-label="Close">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                  <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="assistant-messages" role="log" aria-live="polite">
            {messages.map((msg, i) => (
              <div key={i} className={`assistant-msg assistant-msg--${msg.role}`}>
                {msg.role === 'bot' ? renderBotText(msg.text) : msg.text}
                {msg.results && (
                  <ol className="assistant-results">
                    {msg.results.map((v, n) => (
                      <li key={v.id} className="assistant-result">
                        <img src={`https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`} alt="" loading="lazy" />
                        <div className="assistant-result-info">
                          <b><i>{n + 1}</i> {v.title}</b>
                          <span>{v.channel}{v.durationSeconds !== null ? ` · ${clock(v.durationSeconds)}` : ''}</span>
                          <div className="assistant-result-actions">
                            <button type="button" disabled={working} onClick={() => pickResult('summarize', msg.source, n + 1)}>Summarize</button>
                            <button type="button" disabled={working} onClick={() => pickResult('reel', msg.source, n + 1)}>Make a reel</button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
            {isTyping && (
              <div className="assistant-typing">
                <div className="assistant-typing-dot" />
                <div className="assistant-typing-dot" />
                <div className="assistant-typing-dot" />
              </div>
            )}
            {pending && (
              <div className="assistant-confirm" role="group" aria-label="Confirm">
                <p>
                  {pending.kind === 'reel'
                    ? <>Make a reel from <b>{pending.chosen[0].title}</b>?</>
                    : <>Summarize {pending.chosen.length === 1 ? <b>{pending.chosen[0].title}</b> : <b>{pending.chosen.length} videos</b>}?</>}
                </p>
                {pending.chosen.length > 1 && (
                  <ul>{pending.chosen.map((v) => <li key={v.id}>{v.title}</li>)}</ul>
                )}
                {pending.kind === 'summarize' && (
                  <div className="assistant-chips" role="group" aria-label="Summary length">
                    {DURATIONS.map((m) => (
                      <button key={m} type="button" aria-pressed={pending.minutes === m}
                        className={pending.minutes === m ? 'is-on' : ''}
                        onClick={() => setPending({ ...pending, minutes: m })}>{m} min</button>
                    ))}
                  </div>
                )}
                <div className="assistant-confirm-actions">
                  <button type="button" className="assistant-go" onClick={confirmPending}>Start</button>
                  <button type="button" onClick={cancelPending}>Cancel</button>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {signedIn ? (
            <form className="assistant-input" onSubmit={handleSend}>
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Search, summarize, make a reel…"
                maxLength={300}
                disabled={working}
                aria-label="Message the assistant"
              />
              <button type="submit" disabled={working || !input.trim()}>Send</button>
            </form>
          ) : (
            <p className="assistant-signin">Sign in to let me search and summarize for you.</p>
          )}

          {/* Quick Replies */}
          {currentOptions.length > 0 && !isTyping && (
            <div className="assistant-replies">
              {currentOptions.map(opt => (
                <button key={opt} className="assistant-reply-btn" onClick={() => handleQuickReply(opt)}>
                  {opt}
                </button>
              ))}
            </div>
          )}

        </div>
      )}

      {/* Floating Action Button */}
      <div
        className="assistant-fab"
        data-testid="assistant-fab"
        ref={fabRef}
        role="button"
        tabIndex={0}
        aria-label={isOpen ? 'Close the assistant' : 'Open the assistant'}
        aria-expanded={isOpen}
        onClick={isOpen ? handleClose : handleOpen}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          if (isOpen) handleClose(); else handleOpen();
        }}
      >
        <div className={`assistant-fab-btn ${!isOpen ? 'assistant-fab-btn--breathing' : ''}`}>
          {!hasOpened && <div className="assistant-notification-dot" />}
          {!isOpen && <div className="assistant-orbit-spark" />}
          {isOpen ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none">
              <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14z"
                    fill="white" opacity="0.95" />
              <path d="M19 2l.5 1.5L21 4l-1.5.5L19 6l-.5-1.5L17 4l1.5-.5L19 2z"
                    fill="white" opacity="0.8" />
            </svg>
          )}
        </div>
      </div>
    </>
  );
};

export default AssistantWidget;
