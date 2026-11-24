import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import useDialogA11y from '../utils/useDialogA11y.js';
import { clearSession } from '../utils/session.js';
import ShellIcon from './ShellIcon.jsx';
import CommandPalette from './CommandPalette.jsx';
import ActiveJobPill from './ActiveJobPill.jsx';
import useShellState from './useShellState.js';
import { getMenu, getTabs, isItemActive, readStoredUser } from './shellConfig.js';
import './shell.css';

/**
 * Signed-in app frame: docked sidebar (desktop), overlay rail (tablet), drawer +
 * bottom tab bar (phone). Page scrolling stays on the window so existing pages,
 * sticky bars and scroll restoration behave exactly as before.
 */
export default function AppShell({ children }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { mode, rail, open, expanded, toggle, setOpen, closeTransient } = useShellState(pathname);
  const [user, setUser] = useState(readStoredUser);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [tip, setTip] = useState(null);
  const touchStart = useRef(null);

  const role = user?.role;
  const menu = useMemo(() => getMenu(role), [role]);
  const tabs = useMemo(() => getTabs(role), [role]);
  const displayName = user?.username || 'Account';
  const mobile = mode === 'mobile';

  useEffect(() => { setUser(readStoredUser()); }, [pathname]);

  const closeDrawer = useCallback(() => setOpen(false), [setOpen]);
  const drawerRef = useDialogA11y(mobile && open, closeDrawer);

  const logout = useCallback(() => {
    clearSession();
    navigate('/login');
  }, [navigate]);

  // Body hooks other components key off (assistant bubble lifts above the tab bar).
  useEffect(() => {
    document.body.classList.add('vfs-on');
    return () => document.body.classList.remove('vfs-on', 'vfs-has-tabbar');
  }, []);
  useEffect(() => {
    document.body.classList.toggle('vfs-has-tabbar', mobile);
  }, [mobile]);

  // Ctrl/⌘+B toggles the sidebar, Ctrl/⌘+K opens the palette, Esc folds the tablet rail.
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'b') { e.preventDefault(); toggle(); }
      else if (mod && key === 'k') { e.preventDefault(); setPaletteOpen((v) => !v); }
      else if (e.key === 'Escape' && expanded && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
        closeTransient();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggle, expanded, closeTransient]);

  // Edge swipe opens the phone drawer; swiping it back closes it.
  useEffect(() => {
    if (!mobile) return undefined;
    const onStart = (e) => {
      const t = e.touches[0];
      touchStart.current = { x: t.clientX, y: t.clientY };
    };
    const onEnd = (e) => {
      const s = touchStart.current;
      touchStart.current = null;
      if (!s) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - s.x;
      const dy = Math.abs(t.clientY - s.y);
      if (Math.abs(dx) < 70 || dy > 50) return;
      if (!open && s.x < 24 && dx > 0) setOpen(true);
      else if (open && dx < 0) setOpen(false);
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchend', onEnd);
    };
  }, [mobile, open, setOpen]);

  const showTip = (label) => (e) => {
    if (!rail || mobile) return;
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, left: r.right + 12, top: r.top + r.height / 2 });
  };
  const hideTip = () => setTip(null);

  const paletteItems = useMemo(() => {
    const pages = menu.flatMap(([, items]) => items).map((it) => ({
      key: it.to.replace(/\W+/g, '-'), label: it.label, icon: it.icon, run: () => navigate(it.to),
    }));
    return [
      ...pages,
      { key: 'home', label: 'Back to site', icon: 'home', run: () => navigate('/') },
      { key: 'logout', label: 'Log out', icon: 'out', run: logout },
    ];
  }, [menu, navigate, logout]);

  const scrimTap = () => (mobile ? setOpen(false) : closeTransient());
  const sideHidden = mobile && !open;
  const className = [
    'vfs', `vfs--${mode}`, rail ? 'vfs--rail' : '', open ? 'vfs--open' : '', expanded ? 'vfs--expanded' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={className}>
      <div className="vfs-scrim" onClick={scrimTap} aria-hidden="true" />

      <aside
        className="vfs-side"
        id="vfs-side"
        ref={drawerRef}
        aria-label="Main navigation"
        role={mobile && open ? 'dialog' : undefined}
        aria-modal={mobile && open ? 'true' : undefined}
        tabIndex={mobile && open ? -1 : undefined}
        inert={sideHidden ? '' : undefined}
      >
        {!mobile && (
          <button
            type="button"
            className="vfs-edge"
            onClick={toggle}
            aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!rail}
            aria-controls="vfs-side"
          >
            <ShellIcon name="chev" size={14} />
          </button>
        )}
        <div className="vfs-side-in">
          <div className="vfs-side-h">
            <Link to="/" className="vfs-logo" aria-label="VidFusion home" onMouseEnter={showTip('VidFusion')} onMouseLeave={hideTip}>
              <img src={`${process.env.PUBLIC_URL}/video_summarizer_icon.png`} alt="" />
              <span className="vfs-lbl">VidFusion</span>
            </Link>
            {mobile && (
              <button type="button" className="vfs-icbtn vfs-close" aria-label="Close menu" onClick={closeDrawer}>
                <ShellIcon name="x" />
              </button>
            )}
          </div>

          <button
            type="button"
            className="vfs-jump"
            onClick={() => setPaletteOpen(true)}
            onMouseEnter={showTip('Jump to…')}
            onMouseLeave={hideTip}
            aria-label="Jump to a page"
          >
            <ShellIcon name="search" />
            <span className="vfs-lbl">Jump to…</span>
            {!mobile && <kbd className="vfs-kbd">Ctrl K</kbd>}
          </button>

          <nav className="vfs-nav" aria-label="Pages">
            {menu.map(([group, items]) => (
              <div key={group} className="vfs-group" role="group" aria-label={group}>
                <div className="vfs-grp">{group}</div>
                {items.map((it) => {
                  const active = isItemActive(it, pathname);
                  return (
                    <Link
                      key={it.to}
                      to={it.to}
                      className={`vfs-item${active ? ' is-on' : ''}`}
                      aria-current={active ? 'page' : undefined}
                      onMouseEnter={showTip(it.label)}
                      onMouseLeave={hideTip}
                      onFocus={showTip(it.label)}
                      onBlur={hideTip}
                    >
                      <ShellIcon name={it.icon} />
                      <span className="vfs-lbl">{it.label}</span>
                    </Link>
                  );
                })}
              </div>
            ))}
            <div className="vfs-group vfs-group--end">
              <Link to="/" className="vfs-item" onMouseEnter={showTip('Back to site')} onMouseLeave={hideTip}>
                <ShellIcon name="home" />
                <span className="vfs-lbl">Back to site</span>
              </Link>
              <button type="button" className="vfs-item vfs-item--danger" onClick={logout} onMouseEnter={showTip('Log out')} onMouseLeave={hideTip}>
                <ShellIcon name="out" />
                <span className="vfs-lbl">Log out</span>
              </button>
            </div>
          </nav>

          <div className="vfs-ucard">
            <div className="vfs-av" aria-hidden="true">{displayName.charAt(0).toUpperCase()}</div>
            <div className="vfs-meta">
              <b>{displayName}</b>
              <small>{role === 'admin' ? 'Admin' : 'User'}</small>
            </div>
          </div>
        </div>
      </aside>

      <div className="vfs-main"><ActiveJobPill />{children}</div>

      <nav className="vfs-tabbar" aria-label="Quick navigation">
        {tabs.map((it) => {
          const active = isItemActive(it, pathname);
          return (
            <Link key={it.to} to={it.to} className={`vfs-tab${active ? ' is-on' : ''}`} aria-current={active ? 'page' : undefined}>
              <ShellIcon name={it.icon} size={22} />
              <span>{it.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          className={`vfs-tab${open ? ' is-on' : ''}`}
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="vfs-side"
        >
          <ShellIcon name="menu" size={22} />
          <span>Menu</span>
        </button>
      </nav>

      {tip && (
        <div className="vfs-tip is-on" role="presentation" style={{ left: tip.left, top: tip.top }}>{tip.label}</div>
      )}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} items={paletteItems} />
    </div>
  );
}
