import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import AppShell from './AppShell.jsx';

const setWidth = (width) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  act(() => { window.dispatchEvent(new Event('resize')); });
};

const Where = () => <div data-testid="where">{useLocation().pathname}</div>;

const renderShell = (path = '/search-by-title') => render(
  <MemoryRouter initialEntries={[path]}>
    <AppShell>
      <Routes><Route path="*" element={<Where />} /></Routes>
    </AppShell>
  </MemoryRouter>
);

const signIn = (user = { username: 'sam', role: 'user' }) => {
  localStorage.setItem('user', JSON.stringify(user));
  localStorage.setItem('access_token', 'x.y.z');
};

beforeEach(() => { localStorage.clear(); signIn(); setWidth(1366); });

describe('AppShell on desktop', () => {
  test('shows the user menu, marks the current page and renders the page content', () => {
    renderShell('/merged-player/abc');
    const nav = screen.getByRole('navigation', { name: 'Pages' });
    expect(within(nav).getByRole('link', { name: 'Search' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).queryByRole('link', { name: 'Users' })).toBeNull();
    expect(screen.getByTestId('where')).toHaveTextContent('/merged-player/abc');
    expect(screen.getByText('sam')).toBeInTheDocument();
  });

  test('the collapse choice is remembered and Ctrl+B toggles it', () => {
    const { container, unmount } = renderShell();
    const shell = container.querySelector('.vfs');
    expect(shell).not.toHaveClass('vfs--rail');

    fireEvent.keyDown(document, { key: 'b', ctrlKey: true });
    expect(shell).toHaveClass('vfs--rail');
    expect(localStorage.getItem('vf-rail')).toBe('1');
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');

    unmount();
    const again = renderShell().container.querySelector('.vfs');
    expect(again).toHaveClass('vfs--rail');
  });

  test('admins see the admin group', () => {
    signIn({ username: 'root', role: 'admin' });
    renderShell('/admin-stats');
    const nav = screen.getByRole('navigation', { name: 'Pages' });
    expect(within(nav).getByRole('link', { name: 'Users' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  });

  test('Log out clears the whole session', () => {
    renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(localStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });
});

describe('command palette', () => {
  test('Ctrl+K opens it, typing filters, Enter navigates', () => {
    renderShell('/search-by-title');
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const box = screen.getByRole('combobox', { name: 'Jump to a page' });
    fireEvent.change(box, { target: { value: 'disc' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('where')).toHaveTextContent('/suggested-podcasts');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  test('shows an empty state and closes on Escape', () => {
    renderShell();
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzzz' } });
    expect(screen.getByText('No matching pages')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

describe('AppShell on a phone', () => {
  beforeEach(() => setWidth(390));

  test('the drawer starts closed and inert; the tab bar carries the main pages', () => {
    const { container } = renderShell();
    expect(container.querySelector('.vfs')).toHaveClass('vfs--mobile');
    expect(container.querySelector('.vfs-side')).toHaveAttribute('inert');
    const tabs = screen.getByRole('navigation', { name: 'Quick navigation' });
    expect(within(tabs).getAllByRole('link').map((l) => l.textContent)).toEqual(['Search', 'Discover', 'Shorts', 'Library']);
    expect(document.body).toHaveClass('vfs-has-tabbar');
  });

  test('Menu opens the drawer, Escape closes it, and navigating closes it', () => {
    const { container } = renderShell();
    const shell = container.querySelector('.vfs');
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(shell).toHaveClass('vfs--open');
    expect(container.querySelector('.vfs-side')).not.toHaveAttribute('inert');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(shell).not.toHaveClass('vfs--open');

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(within(container.querySelector('.vfs-side')).getByRole('link', { name: 'Discover' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/suggested-podcasts');
    expect(shell).not.toHaveClass('vfs--open');
  });

  test('growing the window past the phone breakpoint drops a stale drawer', () => {
    const { container } = renderShell();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    setWidth(1366);
    expect(container.querySelector('.vfs')).not.toHaveClass('vfs--open');
    expect(container.querySelector('.vfs')).toHaveClass('vfs--desktop');
  });
});

describe('AppShell on a tablet', () => {
  test('is a rail that expands on demand and folds with Escape', () => {
    setWidth(900);
    const { container } = renderShell();
    const shell = container.querySelector('.vfs');
    expect(shell).toHaveClass('vfs--tablet', 'vfs--rail');
    fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(shell).toHaveClass('vfs--expanded');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(shell).not.toHaveClass('vfs--expanded');
  });
});
