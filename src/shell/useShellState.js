import { useCallback, useEffect, useState } from 'react';
import { viewportMode } from './shellConfig.js';

const RAIL_KEY = 'vf-rail';

const readCollapsed = () => {
  try { return localStorage.getItem(RAIL_KEY) === '1'; } catch { return false; }
};

/**
 * Sidebar state machine.
 *   desktop : docked; collapsed to a rail by the user (persisted)
 *   tablet  : always a rail that overlays content; expands on demand
 *   mobile  : hidden drawer opened from the tab bar
 * Transient state (drawer, tablet expansion) resets on navigation and when the
 * viewport changes class, so a rotated phone never keeps a stale drawer open.
 */
export default function useShellState(pathname) {
  const [mode, setMode] = useState(() => viewportMode(window.innerWidth));
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onResize = () => setMode(viewportMode(window.innerWidth));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => { setOpen(false); setExpanded(false); }, [pathname]);
  useEffect(() => {
    if (mode !== 'mobile') setOpen(false);
    if (mode !== 'tablet') setExpanded(false);
  }, [mode]);

  useEffect(() => {
    try { localStorage.setItem(RAIL_KEY, collapsed ? '1' : '0'); } catch { /* private mode: preference just isn't kept */ }
  }, [collapsed]);

  const rail = mode === 'desktop' ? collapsed : mode === 'tablet' ? !expanded : false;

  const toggle = useCallback(() => {
    if (mode === 'desktop') setCollapsed((v) => !v);
    else if (mode === 'tablet') setExpanded((v) => !v);
    else setOpen((v) => !v);
  }, [mode]);

  const closeTransient = useCallback(() => { setOpen(false); setExpanded(false); }, []);

  return { mode, rail, open, expanded, toggle, setOpen, closeTransient };
}
