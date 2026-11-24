import {
  getMenu, getTabs, isItemActive, isPlatformPath, readStoredUser, viewportMode,
} from './shellConfig.js';

describe('isPlatformPath', () => {
  test.each([
    '/search-by-title', '/search-by-keywords', '/search/machine%20learning', '/transcript-viewer/abc',
    '/suggested-podcasts', '/merged-player/123', '/merge-preview', '/video-player/abc', '/reels',
    '/account-info', '/security', '/history', '/admin-stats', '/admin-users', '/admin-history',
  ])('%s is inside the shell', (path) => expect(isPlatformPath(path)).toBe(true));

  test.each(['/', '/login', '/signup', '/about', '/contact', '/forgot-password', '/verify-code', '/searching', '/history-old'])(
    '%s keeps the public frame', (path) => expect(isPlatformPath(path)).toBe(false)
  );
});

describe('menus', () => {
  const labels = (role) => getMenu(role).flatMap(([, items]) => items.map((i) => i.label));

  test('users never get admin destinations', () => {
    expect(labels('user')).not.toContain('Users');
    expect(labels('user')).not.toContain('Overview');
    expect(getMenu('user').flatMap(([, items]) => items.map((i) => i.to))).not.toContain('/admin-users');
  });

  test('unknown or missing roles fall back to the user menu', () => {
    expect(labels(undefined)).toEqual(labels('user'));
    expect(labels('superuser')).toEqual(labels('user'));
  });

  test('admins get the admin group first and their own account pages', () => {
    expect(getMenu('admin')[0][0]).toBe('Admin');
    const links = getMenu('admin').flatMap(([, items]) => items.map((i) => i.to));
    expect(links).toEqual(expect.arrayContaining(['/admin-stats', '/admin-users', '/admin-history', '/admin-account-info']));
    expect(links).not.toContain('/account-info');
  });

  test('tab bars leave the fifth slot for the Menu button', () => {
    expect(getTabs('user')).toHaveLength(4);
    expect(getTabs('admin')).toHaveLength(4);
  });
});

describe('Settings owns the security page', () => {
  const settings = (role) => getMenu(role).flatMap(([, items]) => items).find((i) => i.label === 'Settings');

  test('security is a tab of Settings, not a separate menu entry', () => {
    ['user', 'admin'].forEach((role) => {
      const labels = getMenu(role).flatMap(([, items]) => items.map((i) => i.label));
      expect(labels).not.toContain('Security');
    });
    expect(isItemActive(settings('user'), '/security')).toBe(true);
    expect(isItemActive(settings('user'), '/account-info')).toBe(true);
    expect(isItemActive(settings('admin'), '/admin-security')).toBe(true);
  });
});

describe('isItemActive', () => {
  const search = getMenu('user')[0][1][0];
  const keywords = getMenu('user')[0][1][1];

  test('the Search item stays active across the whole summarise flow', () => {
    ['/search-by-title', '/merge-preview', '/summarized-player', '/merged-player/abc', '/video-player/xyz']
      .forEach((p) => expect(isItemActive(search, p)).toBe(true));
  });

  test('keyword search owns /search/:query and not the title search', () => {
    expect(isItemActive(keywords, '/search/trial%20and%20error')).toBe(true);
    expect(isItemActive(keywords, '/search-by-keywords')).toBe(true);
    expect(isItemActive(search, '/search/trial')).toBe(false);
  });
});

describe('viewportMode', () => {
  test.each([[390, 'mobile'], [760, 'mobile'], [761, 'tablet'], [1100, 'tablet'], [1101, 'desktop'], [1920, 'desktop']])(
    'width %i is %s', (width, mode) => expect(viewportMode(width)).toBe(mode)
  );
});

describe('readStoredUser', () => {
  afterEach(() => localStorage.clear());

  test('returns the stored user', () => {
    localStorage.setItem('user', JSON.stringify({ username: 'sam', role: 'user' }));
    expect(readStoredUser()).toEqual({ username: 'sam', role: 'user' });
  });

  test('returns null for missing, corrupt or non-object values', () => {
    expect(readStoredUser()).toBeNull();
    localStorage.setItem('user', '{not json');
    expect(readStoredUser()).toBeNull();
    localStorage.setItem('user', '"text"');
    expect(readStoredUser()).toBeNull();
  });
});
