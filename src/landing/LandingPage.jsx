import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getSourceLimit, useSourceLimit } from '../utils/sourceSelection.js';
import { currentUser } from '../utils/session.js';
import { LEAVE_PAGE_NOTE } from '../utils/activeJob.js';
import './landing.css';

// The larger of the two per-type limits: the most any summary can combine.
const maxSources = () => Math.max(getSourceLimit('overall'), getSourceLimit('keyword'));

// Where a signed-in user's "Dashboard" button goes.
const DASHBOARD_PATH = '/search-by-title';

const img = (name) => `${process.env.PUBLIC_URL}/landing/${name}`;
// Every landing class is prefixed `lp-` so it cannot collide with the rest of the app's CSS.
const cx = (...a) => a.flat().filter(Boolean).join(' ').split(/\s+/).map((t) => `lp-${t}`).join(' ');
const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const ICONS = {
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  play: '<path d="M6 4l14 8-14 8z" style="fill:currentColor"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 010 6"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18"/>',
  chevd: '<path d="M6 9l6 6 6-6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  trend: '<path d="M3 17l6-6 4 4 8-8M15 7h6v6"/>',
  flask: '<path d="M9 3h6M10 3v6L4 19a1 1 0 001 2h14a1 1 0 001-2l-6-10V3"/>',
  heart: '<path d="M12 21s-8-5-8-11a5 5 0 019-3 5 5 0 019 3c0 6-8 11-8 11z"/>',
};

const Icon = ({ n, style }) => (
  // Static, trusted path data defined above.
  <svg viewBox="0 0 24 24" aria-hidden="true" style={style} dangerouslySetInnerHTML={{ __html: ICONS[n] }} />
);

const PHRASES = [
  'Into 60 Seconds of Insight',
  'Into a Concise Masterclip',
  'Into Actionable Knowledge',
  'Into Minutes of Knowledge',
];
const SUMMARY_MINUTES = [5, 10, 15, 20, 30];
const DEMO_STATUS = ['Reading transcripts', 'Picking moments', 'Writing summary', 'Cutting shorts', 'Ready'];

const TLDR =
  'AI is basically trying to simulate with a computer something that would match or exceed human intelligence. Unsupervised learning is kind of like walking into a room full of people and figuring out which ones are introverts versus extroverts based on their behavior patterns.';
const EVENTS = [
  'Unsupervised learning is like figuring out introverts versus extroverts from behavior.',
  'AI tries to simulate something that would match or exceed human intelligence.',
  'Models range from a straight-line regression to deep networks with billions of parameters.',
  'Reinforcement learning is all about trial and error, like humans trying something for the first time.',
];
const CHAPTERS = [
  ['Exceed Human Intelligence', 'AI tries to simulate something that would match or exceed human intelligence.'],
  ['Versus Extroverts Based', 'Unsupervised learning is like figuring out introverts versus extroverts from behavior.'],
  ['Mysterious Black Box', "Machine learning isn't a mysterious black box. It's data, algorithms and trial and error."],
];

const faq = () => [
  ['Which videos can I use?', `Any public YouTube video, 1–${maxSources()} per summary. The licence is shown on every video before you create.`],
  ['Can I trust the summaries?', 'Summaries are checked against the transcript, so names, facts and quotes come from what was actually said.'],
  ['What if a video has no captions?', 'The transcript is recovered from the audio, including non-English speech.'],
  ['Can I publish what I create?', 'Everything starts as a private preview. Export and publishing unlock only when the source rights allow it.'],
  ['How long does it take?', `A few minutes for a typical summary. ${LEAVE_PAGE_NOTE}`],
];

/* ---------- hooks ---------- */

function useTyping(phrases) {
  const [text, setText] = useState(prefersReducedMotion() ? phrases[0] : '');
  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    let i = 0;
    let c = 0;
    let deleting = false;
    let timer;
    const tick = () => {
      const phrase = phrases[i];
      if (!deleting) {
        c += 1;
        setText(phrase.slice(0, c));
        if (c === phrase.length) { deleting = true; timer = setTimeout(tick, 2200); return; }
        timer = setTimeout(tick, 70);
      } else {
        c -= 1;
        setText(phrase.slice(0, c));
        if (c === 0) { deleting = false; i = (i + 1) % phrases.length; timer = setTimeout(tick, 450); return; }
        timer = setTimeout(tick, 35);
      }
    };
    timer = setTimeout(tick, 400);
    return () => clearTimeout(timer);
  }, [phrases]);
  return text;
}

function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll('.lp-rv');
    if (!('IntersectionObserver' in window) || prefersReducedMotion()) {
      els.forEach((e) => e.classList.add('lp-in'));
      return undefined;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add('lp-in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12 });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
}

const scrollToId = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

/* ---------- small pieces ---------- */

const Play = ({ size = 60 }) => (
  <div className={cx('playbtn')} style={{ width: size, height: size }}><Icon n="play" /></div>
);

const Wave = ({ count = 40, tall = 60, base = 14 }) => (
  <div className={cx('wave')} style={{ justifyContent: 'center', height: tall + base, gap: 5 }}>
    {Array.from({ length: count }, (_, i) => (
      <i key={i} style={{ height: base + Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23)) * tall, animationDelay: `${(i % 9) * 0.09}s` }} />
    ))}
  </div>
);

const Phone = ({ src, cap, max = 150 }) => (
  <div className={cx('phone')} style={{ maxWidth: max, margin: 0 }}>
    <img src={src} alt="" loading="lazy" />
    {cap && <div className={cx('cap')} style={{ fontSize: 11 }}>{cap}</div>}
  </div>
);

/* ---------- sections ---------- */

function Nav({ cta }) {
  const [stuck, setStuck] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 10);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : '';
    return () => { document.body.style.overflow = ''; };
  }, [open]);
  const links = [['feat', 'Features'], ['outs', 'Outputs'], ['how', 'How it works'], ['faq', 'FAQ']];
  const jump = (id) => { setOpen(false); scrollToId(id); };
  return (
    <>
      <header className={cx('lnav', stuck && 'stuck')}>
        <div className={cx('in')}>
          <a className={cx('logo')} href="#top" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
            <img src={`${process.env.PUBLIC_URL}/video_summarizer_icon.png`} alt="" />VidFusion
          </a>
          <nav className={cx('links')} aria-label="Sections">
            {links.map(([id, label]) => <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); jump(id); }}>{label}</a>)}
          </nav>
          <div className={cx('row')}>
            <button type="button" className={cx('btn', 'sm', 'pri')} onClick={cta.run}>{cta.label}</button>
            <button type="button" className={cx('icbtn', 'burger')} aria-label="Open menu" onClick={() => setOpen(true)}><Icon n="menu" /></button>
          </div>
        </div>
      </header>
      <div className={cx('mnav', open && 'open')} aria-hidden={!open}>
        <div className={cx('row')} style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <span className={cx('logo')}><img src={`${process.env.PUBLIC_URL}/video_summarizer_icon.png`} alt="" />VidFusion</span>
          <button type="button" className={cx('icbtn')} aria-label="Close menu" onClick={() => setOpen(false)}><Icon n="x" /></button>
        </div>
        {links.map(([id, label]) => <a key={id} href={`#${id}`} onClick={(e) => { e.preventDefault(); jump(id); }}>{label}</a>)}
        <div className={cx('row')} style={{ marginTop: 20, gap: 10 }}>
          <button type="button" className={cx('btn', 'pri', 'block')} onClick={() => { setOpen(false); cta.run(); }}>{cta.label}</button>
        </div>
      </div>
    </>
  );
}

function Hero({ cta }) {
  const typed = useTyping(PHRASES);
  const [step, setStep] = useState(prefersReducedMotion() ? 4 : 0);
  const [saveIdx, setSaveIdx] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    let k = 0;
    const id = setInterval(() => { k = (k + 1) % 7; setStep(Math.min(k, 4)); }, 1500);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    const id = setInterval(() => setSaveIdx((i) => (i + 1) % SUMMARY_MINUTES.length), 4000);
    return () => clearInterval(id);
  }, []);
  const minutes = SUMMARY_MINUTES[saveIdx];
  const saved = 120 - minutes;
  const stats = [[`1–${maxSources()}`, 'Videos per summary'], ['5–30m', 'Summary length'], ['Real', 'Speaker audio'], ['Cited', 'From the transcript']];
  const tile = (i) => cx('t', step > i && 'on');
  return (
    <div className={cx('wrap')}>
      <div className={cx('hero')} id="top">
        <div>
          <span className={cx('pill')}><b />AI-Powered Video Intelligence</span>
          <h1 aria-label={`Transform Hours of Video ${PHRASES[0]}`}>
            Transform Hours of Video
            <span className={cx('gt')} aria-hidden="true"><span>{typed}</span><span className={cx('cursor')} /></span>
          </h1>
          <p className={cx('lead')}>Search YouTube, merge multiple sources, and get concise summaries in the speakers&apos; own voices.</p>
          <div className={cx('cta')}>
            <button type="button" className={cx('btn', 'pri')} onClick={cta.run}><Icon n="play" />{cta.long}</button>
            <button type="button" className={cx('btn')} onClick={() => scrollToId('outs')}>See what you get</button>
          </div>
          <div className={cx('stats')}>
            {stats.map(([b, s]) => <div key={s} className={cx('stat')}><b>{b}</b><span>{s}</span></div>)}
          </div>
        </div>
        <div style={{ position: 'relative' }}>
          <div className={cx('hstage')}>
            <div className={cx('hbar')}>
              <span className={cx('lnk')}><Icon n="link" />youtube.com/watch…</span>
              <span className={cx('sp')} />
              <span className={cx('tag', 'bl')}>{step < 4 && <span className={cx('spin')} style={{ width: 12, height: 12 }} />}{DEMO_STATUS[step]}</span>
            </div>
            <div className={cx('hgrid')}>
              <div className={`${tile(0)} ${cx('main')}`} style={{ aspectRatio: '16/9' }}>
                <div className={cx('sk', 'skel')} />
                <div className={cx('ct')} style={{ height: '100%' }}>
                  <div className={cx('vframe')} style={{ height: '100%' }}>
                    <img src={img('rl.jpg')} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    <Play />
                  </div>
                </div>
              </div>
              <div className={tile(1)}>
                <div className={cx('sk', 'skel')} />
                <div className={cx('ct', 'pad')}>
                  <div className={cx('lab')}>TL;DR</div>
                  <p className={cx('tldr')} style={{ fontSize: 13 }}>AI is trying to simulate something that would match or exceed human intelligence.</p>
                </div>
              </div>
              <div className={tile(2)}>
                <div className={cx('sk', 'skel')} />
                <div className={cx('ct', 'pad')}>
                  <div className={cx('lab')}>Chapters</div>
                  {CHAPTERS.map(([t], i) => (
                    <div key={t} className={cx('chap')} style={{ padding: '3px 0' }}>
                      <span className={cx('n')} style={{ width: 24, height: 24, fontSize: 10 }}>0{i + 1}</span>
                      <span className={cx('sm')}>{t}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className={cx('hreel', step > 3 && 'on')}>
              <div className={cx('phone')} style={{ maxWidth: 118, borderWidth: 4, borderRadius: 20 }}>
                <img src={img('rl-reel.jpg')} alt="" />
                <div className={cx('cap')} style={{ fontSize: 9, bottom: 10 }}>Agent learns through trial and error</div>
              </div>
            </div>
          </div>
          <div className={cx('save')} aria-hidden="true">
            <div className={cx('big')}><span>2h+</span><Icon n="arrow" style={{ width: 22, color: 'var(--b4)' }} /><em>{minutes} min</em></div>
            <div className={cx('s2')}>You save {Math.floor(saved / 60)}h {saved % 60}m</div>
          </div>
        </div>
      </div>
    </div>
  );
}

// One card per source video, and neighbours never share a subject, so nothing
// looks repeated before the loop restarts. Keep the loop longer than a wide
// screen (about 2,900px here) or both copies of a card show at once.
const MARQUEE = [
  ['strip-cicd-1.jpg', 'Summary'], ['strip-talk-1.jpg', 'Short', true], ['strip-ml-1.jpg', 'Video'], ['strip-sql.jpg', 'Merge'],
  ['strip-queue-1.jpg', 'Video'], ['strip-talk-2.jpg', 'Short', true], ['strip-network.jpg', 'Summary'], ['strip-backprop.jpg', 'Video'],
  ['strip-career.jpg', 'Summary'], ['strip-lecture.jpg', 'Short', true], ['strip-cicd-2.jpg', 'Merge'], ['strip-ml-2.jpg', 'Video'],
  ['strip-queue-2.jpg', 'Summary'], ['strip-talk-3.jpg', 'Short', true],
];

function Marquee() {
  const items = [...MARQUEE, ...MARQUEE];
  return (
    <div className={cx('marq')} aria-hidden="true">
      <div className={cx('tr')}>
        {items.map(([file, label, vertical], i) => (
          <div key={i} className={cx('mi', vertical && 'v')} style={vertical ? { aspectRatio: '9/16' } : undefined}>
            <img src={img(file)} alt="" loading="lazy" style={vertical ? { height: '100%', width: 'auto' } : undefined} />
            <span className={cx('tag', vertical ? 'vi' : 'bl')}>{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const Mini = ({ src, sel }) => (
  <div className={cx('mini', sel && 'sel')}>
    <img src={src} alt="" loading="lazy" />
    <span className={cx('sd')}><Icon n="check" /></span>
  </div>
);

function Features({ go }) {
  const rows = [
    {
      ac: '71,139,224', tag: 'Most Popular', title: 'Search by Title',
      text: 'Find any YouTube video by exact title. Select multiple sources and distill hours of content into one sharp AI brief.',
      bullets: [`Pick 1–${maxSources()} sources`, 'Licence shown before you create'],
      cta: 'Search now', path: '/search-by-title',
      visual: (
        <>
          <div className={cx('search')}><Icon n="search" /><input aria-label="Example search" value="Machine learning explained" readOnly tabIndex={-1} /><span className={cx('tag')}>20 found</span></div>
          <div className={cx('grid', 'g3')} style={{ gap: 10, marginTop: 12 }}>
            <Mini src={img('search-1.jpg')} /><Mini src={img('search-2.jpg')} sel /><Mini src={img('search-3.jpg')} sel />
          </div>
          <div className={cx('row')} style={{ marginTop: 14 }}><span className={cx('tag', 'bl')}>2 selected</span><span className={cx('sp')} /><span className={cx('btn', 'sm', 'pri')} aria-hidden="true">Create summary</span></div>
        </>
      ),
    },
    {
      ac: '139,92,246', tag: 'AI-Curated', title: 'Search by Keywords',
      text: 'Type any topic and let AI surface the most relevant videos. Build a personalized knowledge feed from any domain.',
      bullets: ['Topic-based results', 'Search inside transcripts'],
      cta: 'Explore topics', path: '/search-by-keywords',
      visual: (
        <>
          <div className={cx('float-chips')}>
            {['Machine Learning', 'Productivity', 'Deep Work', 'Neuroscience', 'Startups', 'Finance', 'Design', 'Psychology'].map((t, i) => (
              <span key={t} className={cx('chip', i < 2 && 'on')}>{t}</span>
            ))}
          </div>
          <div className={cx('grid')} style={{ gap: 10, marginTop: 16 }}>
            {[['search-3.jpg', 'AI vs Machine Learning vs Deep Learning', 'The AI Wire'], ['search-1.jpg', '3 Types of Machine Learning', 'Learn With EduArn']].map(([f, t, ch]) => (
              <div key={t} className={cx('row', 'mini')} style={{ padding: 8, gap: 12 }}>
                <div style={{ width: 96, flex: 'none' }}><img src={img(f)} alt="" loading="lazy" style={{ borderRadius: 8 }} /></div>
                <div style={{ minWidth: 0 }}>
                  <b className={cx('sm')} style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t}</b>
                  <span className={cx('muted', 'xs')}>{ch}</span>
                </div>
              </div>
            ))}
          </div>
        </>
      ),
    },
    {
      ac: '16,185,129', tag: 'Curated Feed', title: 'Suggested Videos',
      text: 'Discover trending videos curated by AI across popular topics. From tech to spirituality — explore what matters.',
      bullets: ['15 topics to pick from', 'Select videos, then summarize'],
      cta: 'Discover now', path: '/suggested-podcasts',
      visual: (
        <>
          <div className={cx('grid', 'g4')} style={{ gap: 8, marginBottom: 12 }}>
            {[['cpu', 'Tech', '#1d4ed8,#6d28d9'], ['trend', 'Business', '#0f766e,#1d4ed8'], ['flask', 'Science', '#7c2d12,#6d28d9'], ['heart', 'Health', '#166534,#0e7490']].map(([ic, name, g], i) => {
              const [a, b] = g.split(',');
              return (
                <div key={name} className={cx('cat', i === 0 && 'on')} style={{ background: `linear-gradient(135deg,${a}aa,${b}88),var(--card)` }}>
                  <Icon n={ic} /><b className={cx('xs')}>{name}</b>
                </div>
              );
            })}
          </div>
          <div className={cx('grid', 'g2')} style={{ gap: 10 }}>
            <div className={cx('mini')}><img src={img('search-3.jpg')} alt="" loading="lazy" /><div className={cx('mt')}><b>AI vs ML vs DL</b></div></div>
            <div className={cx('mini')}><img src={img('search-2.jpg')} alt="" loading="lazy" /><div className={cx('mt')}><b>Machine learning Explained</b></div></div>
          </div>
        </>
      ),
    },
    {
      ac: '245,158,11', tag: 'Multilingual', title: 'Transcript Viewer',
      text: 'Extract full searchable transcripts from any YouTube video with smart paragraph breaks in the original spoken language.',
      bullets: ['Recovered when captions are missing', 'Copy or download as text'],
      cta: 'Extract text', path: '/transcript-viewer',
      visual: (
        <>
          <div className={cx('search')}><Icon n="link" /><input aria-label="Example link" value="youtube.com/watch?v=dQw4w9…" readOnly tabIndex={-1} /></div>
          <div style={{ marginTop: 12 }}>
            {[['00:42', 'First, what an agent actually is.'], ['01:30', 'It takes an action in an environment.'], ['02:10', 'It learns through trial and error to maximize rewards.'], ['03:20', 'Rewards tell it what worked.']].map(([t, l], i) => (
              <div key={t} className={cx('ts', i === 2 && 'cur')} style={i === 2 ? { background: 'rgba(245,158,11,.14)' } : undefined}>
                <time style={i === 2 ? { color: '#fbbf24' } : undefined}>{t}</time><span className={cx('sm')}>{l}</span>
              </div>
            ))}
          </div>
          <div className={cx('row')} style={{ marginTop: 10 }}><span className={cx('tag', 'wr')}><Icon n="globe" />English · 2,847 words</span></div>
        </>
      ),
    },
  ];
  return (
    <section className={cx('wrap', 'sec')} id="feat">
      <div className={cx('shead', 'rv')}>
        <span className={cx('eyebrow')}>Features</span>
        <h2>Everything you need</h2>
        <p className={cx('sub')}>Powerful tools to search, extract, merge and listen to video content — all in one place.</p>
      </div>
      {rows.map((r, i) => (
        <div key={r.title} className={cx('frow', 'rv', i % 2 && 'rev')} style={{ '--ac': r.ac }}>
          <div className={cx('ftx')}>
            <span className={cx('ftag')}>{r.tag}</span>
            <h3>{r.title}</h3>
            <p>{r.text}</p>
            <ul>{r.bullets.map((b) => <li key={b}><Icon n="check" />{b}</li>)}</ul>
            <a className={cx('flink')} href={r.path} onClick={(e) => { e.preventDefault(); go(r.path); }}>{r.cta}<Icon n="arrow" /></a>
          </div>
          <div className={cx('fv')}>{r.visual}</div>
        </div>
      ))}
    </section>
  );
}

const VideoFrame = ({ max, ticks }) => (
  <div className={cx('vframe')} style={max ? { maxWidth: max, margin: 'auto' } : undefined}>
    <img src={img('rl.jpg')} alt="" loading="lazy" />
    <Play />
    <div className={cx('ctl')}>
      <span>2:33 / 4:53</span>
      <div className={cx('bar')} style={{ flex: 1, height: 4, overflow: 'visible', position: 'relative' }}>
        <i style={{ width: '52%' }} />
        {ticks && [0, 34, 68].map((t) => <span key={t} className={cx('tick')} style={{ left: `${t}%` }} />)}
      </div>
    </div>
  </div>
);

function Outputs() {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    const t = setTimeout(() => setIdx((i) => (i + 1) % 5), 6000);
    return () => clearTimeout(t);
  }, [idx]);
  const tabs = [
    ['Highlight video', 'The best moments, stitched together', <VideoFrame key="v" max={720} />],
    ['TL;DR and summary', 'Grounded in what was said', (
      <div key="t">
        <div className={cx('lab')}>TL;DR</div>
        <p className={cx('tldr')} style={{ fontSize: 'clamp(17px,1.7vw,22px)', lineHeight: 1.5 }}>{TLDR}</p>
        <div className={cx('lab')} style={{ margin: '26px 0 12px' }}>Key events</div>
        <div className={cx('grid', 'g2')} style={{ gap: 10 }}>
          {EVENTS.map((e) => (
            <div key={e} className={cx('row', 'sm')} style={{ alignItems: 'flex-start', gap: 10, padding: '12px 14px', borderRadius: 14, background: 'rgba(255,255,255,.04)', border: '1px solid var(--l1)', color: 'var(--t2)' }}>
              <span className={cx('chk')}><Icon n="check" /></span>{e}
            </div>
          ))}
        </div>
      </div>
    )],
    ['Chapters', 'Jump to any topic', (
      <div key="c" className={cx('grid', 'split')} style={{ gap: 22, alignItems: 'center' }}>
        <VideoFrame ticks />
        <div>
          {CHAPTERS.map(([t, d], i) => (
            <div key={t} className={cx('chap')}><span className={cx('n')}>0{i + 1}</span><div><b>{t}</b><p className={cx('muted', 'sm')}>{d}</p></div></div>
          ))}
        </div>
      </div>
    )],
    ['Shorts', 'Vertical clips with captions', (
      <div key="r" className={cx('row')} style={{ justifyContent: 'center', gap: 18, flexWrap: 'wrap' }}>
        <Phone src={img('rl-reel.jpg')} cap="Agent learns through trial and error" />
        <Phone src={img('person-reel.jpg')} />
        <Phone src={img('reel-talk.jpg')} />
      </div>
    )],
    ['Voice', 'Original audio or a narrator', (
      <div key="w" style={{ maxWidth: 560, margin: 'auto', textAlign: 'center' }}>
        <Wave />
        <div className={cx('chips')} style={{ justifyContent: 'center', marginTop: 24 }}>
          <span className={cx('chip', 'on')}><Icon n="volume" />Original audio</span>
          <span className={cx('chip')}><Icon n="mic" />English narrator</span>
          <span className={cx('chip')}><Icon n="globe" />Urdu narrator</span>
        </div>
      </div>
    )],
  ];
  return (
    <section className={cx('wrap', 'sec')} id="outs">
      <div className={cx('shead', 'c', 'rv')}>
        <span className={cx('eyebrow')}>Outputs</span>
        <h2>One link. Five outputs.</h2>
        <p className={cx('sub')}>Everything a summary gives you, created from the real video.</p>
      </div>
      <div className={cx('showc', 'rv')}>
        <div className={cx('otabs')} role="tablist" aria-label="Outputs">
          {tabs.map(([title, sub], i) => (
            <button key={title} type="button" role="tab" aria-selected={idx === i} className={cx('otab', idx === i && 'on')} onClick={() => setIdx(i)}>
              <b>{title}</b><span>{sub}</span><i />
            </button>
          ))}
        </div>
        <div className={cx('ostage')}>
          {tabs.map(([title, , body], i) => (
            <div key={title} role="tabpanel" className={cx('pane', idx === i && 'on')}>{idx === i && body}</div>
          ))}
        </div>
      </div>
    </section>
  );
}

function HowItWorks() {
  const steps = [
    { ac: '71,139,224', n: '1', ic: 'search', title: 'Search & Select', text: `Find YouTube videos by title or keyword. Pick 1–${maxSources()} sources to combine.`,
      visual: <div className={cx('grid', 'g2')} style={{ gap: 8 }}><img src={img('search-2.jpg')} alt="" loading="lazy" style={{ borderRadius: 8 }} /><img src={img('search-3.jpg')} alt="" loading="lazy" style={{ borderRadius: 8 }} /></div> },
    { ac: '139,92,246', n: '2', ic: 'layers', title: 'AI Fusion', text: 'Semantic analysis groups related topics, removes duplicates, and weaves a unified narrative.',
      visual: (
        <>
          <div className={cx('trk')} style={{ height: 16, marginBottom: 8 }}><div className={cx('s', 'show', 'pick')} style={{ left: '6%', width: '14%' }} /><div className={cx('s', 'show')} style={{ left: '30%', width: '12%' }} /><div className={cx('s', 'show', 'pick')} style={{ left: '56%', width: '18%' }} /></div>
          <div className={cx('trk')} style={{ height: 16 }}><div className={cx('s', 'show')} style={{ left: '12%', width: '10%' }} /><div className={cx('s', 'show', 'pick')} style={{ left: '40%', width: '16%' }} /><div className={cx('s', 'show', 'pick')} style={{ left: '70%', width: '12%' }} /></div>
        </>
      ) },
    { ac: '16,185,129', n: '3', ic: 'volume', title: 'Listen & Learn', text: "Get a rich summary with the speakers' own audio, summary chapters, and highlights.",
      visual: <Wave count={30} tall={26} base={6} /> },
  ];
  return (
    <section className={cx('wrap', 'sec')} id="how">
      <div className={cx('shead', 'c', 'rv')}>
        <span className={cx('eyebrow')}>Process</span>
        <h2>How it works</h2>
        <p className={cx('sub')}>Three simple steps to turn hours of video into actionable knowledge.</p>
      </div>
      <div className={cx('tl', 'rv')}>
        <div className={cx('line')}><i /></div>
        {steps.map((s) => (
          <div key={s.title} className={cx('stp')} style={{ '--ac': s.ac }}>
            <div className={cx('node')}><Icon n={s.ic} /><span className={cx('num')}>{s.n}</span></div>
            <h3>{s.title}</h3>
            <p>{s.text}</p>
            <div className={cx('sv')}>{s.visual}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Faq() {
  const [open, setOpen] = useState(-1);
  return (
    <section className={cx('wrap', 'sec')} id="faq">
      <div className={cx('shead', 'c', 'rv')}>
        <span className={cx('eyebrow')}>FAQ</span>
        <h2>Good questions</h2>
      </div>
      <div className={cx('faq', 'rv')}>
        {faq().map(([q, a], i) => (
          <div key={q} className={cx('faqi', open === i && 'open')}>
            <button type="button" aria-expanded={open === i} aria-controls={`lp-a${i}`} onClick={() => setOpen(open === i ? -1 : i)}>
              {q}<Icon n="chevd" />
            </button>
            <div className={cx('ans')} id={`lp-a${i}`}><div><p>{a}</p></div></div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Closing({ loggedIn, onLogin, cta }) {
  return (
    <div className={cx('wrap')}>
      <div className={cx('final', 'rv')}>
        <span className={cx('badge')}>Ready when you are</span>
        <h2>Ready to transform your<br /><span className={cx('grad')}>video experience?</span></h2>
        <p className={cx('lead')} style={{ margin: '0 auto 26px', maxWidth: 420 }}>Start summarizing YouTube videos with AI.</p>
        <div className={cx('row')} style={{ justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className={cx('btn', 'pri')} onClick={cta.run}><Icon n="play" />{cta.long}</button>
          {!loggedIn && <button type="button" className={cx('btn')} onClick={onLogin}>Log in</button>}
        </div>
      </div>
    </div>
  );
}

function Footer({ go }) {
  const link = (path, label) => <a href={path} onClick={(e) => { e.preventDefault(); go(path); }}>{label}</a>;
  return (
    <footer className={cx('foot')}>
      <div className={cx('wrap')}>
        <div className={cx('top')}>
          <div className={cx('brand')}>
            <span className={cx('logo')}><img src={`${process.env.PUBLIC_URL}/video_summarizer_icon.png`} alt="" />VidFusion</span>
            <p>Transform hours of video into minutes of knowledge. Powered by AI.</p>
          </div>
          <div className={cx('cols')}>
            <div><h4>Product</h4>{link('/search-by-title', 'Search Videos')}{link('/transcript-viewer', 'Transcripts')}{link('/suggested-podcasts', 'Suggestions')}</div>
            <div><h4>Company</h4>{link('/about', 'About')}{link('/contact', 'Contact')}</div>
          </div>
        </div>
        <div className={cx('bot')}>
          <span>2026 VidFusion. All rights reserved.</span>
          <span className={cx('row')} style={{ gap: 14 }}>
            <span className={cx('ver')}>v1.0</span>
            <button type="button" className={cx('btn', 'sm', 'ghost')} onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>Back to top</button>
          </span>
        </div>
      </div>
    </footer>
  );
}

export default function LandingPage() {
  // Subscribing re-renders the page when the backend's limits arrive.
  useSourceLimit('overall');
  useSourceLimit('keyword');
  const navigate = useNavigate();
  // A stored user only counts while its token is valid; otherwise this is a visitor.
  const loggedIn = Boolean(currentUser());
  const go = (path) => navigate(path);
  // One primary action, decided by who is looking: visitors sign up, members open the app.
  const cta = loggedIn
    ? { label: 'Dashboard', long: 'Open Dashboard', run: () => go(DASHBOARD_PATH) }
    : { label: 'Get started', long: 'Get started', run: () => go('/signup') };
  const onLogin = () => go('/login');
  useReveal();
  return (
    <div className={cx('root')}>
      <div className={cx('bgfx')} aria-hidden="true" />
      <Nav cta={cta} />
      <Hero cta={cta} />
      <Marquee />
      <Features go={go} />
      <Outputs />
      <HowItWorks />
      <Faq />
      <Closing loggedIn={loggedIn} onLogin={onLogin} cta={cta} />
      <Footer go={go} />
    </div>
  );
}
