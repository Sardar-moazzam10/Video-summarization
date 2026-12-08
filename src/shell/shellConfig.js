// Navigation model for the signed-in app shell. Pure data + helpers so the
// shell component stays presentational and the route rules are unit-testable.

const item = (to, label, icon, match = [to]) => ({ to, label, icon, match });

const SEARCH = item('/search-by-title', 'Search', 'search', [
  '/search-by-title', '/merged-player', '/video-player',
]);
const KEYWORDS = item('/search-by-keywords', 'Keyword search', 'tag', ['/search-by-keywords', '/search/']);
const DISCOVER = item('/suggested-podcasts', 'Discover', 'compass');
const TRANSCRIPTS = item('/transcript-viewer', 'Transcripts', 'doc');
const REELS = item('/shorts', 'Shorts', 'reel');

const WORKSPACE = ['Workspace', [SEARCH, KEYWORDS, DISCOVER, REELS, TRANSCRIPTS]];

const MENUS = {
  user: [
    WORKSPACE,
    ['Account', [
      item('/history', 'Library', 'grid'),
      item('/account-info', 'Settings', 'sliders', ['/account-info', '/security']),
    ]],
  ],
  admin: [
    ['Admin', [
      item('/admin-stats', 'Overview', 'chart'),
      item('/admin-users', 'Users', 'users'),
      item('/admin-history', 'History', 'grid'),
    ]],
    WORKSPACE,
    ['Account', [
      item('/admin-account-info', 'Settings', 'sliders', ['/admin-account-info', '/admin-security']),
    ]],
  ],
};

// Bottom tab bar on phones. The last slot opens the full menu drawer.
const TABS = {
  user: [SEARCH, DISCOVER, REELS, item('/history', 'Library', 'grid')],
  admin: [
    item('/admin-stats', 'Overview', 'chart'),
    item('/admin-users', 'Users', 'users'),
    SEARCH,
    item('/admin-history', 'History', 'grid'),
  ],
};

export const roleKey = (role) => (role === 'admin' ? 'admin' : 'user');
export const getMenu = (role) => MENUS[roleKey(role)];
export const getTabs = (role) => TABS[roleKey(role)];

// Every route that lives inside the shell. Landing, auth, About and Contact keep
// the public top bar.
const PLATFORM_PREFIXES = [
  '/search-by-title', '/search-by-keywords', '/search/', '/transcript-viewer', '/suggested-podcasts',
  '/video-player', '/merged-player', '/shorts', '/reels',
  '/account-info', '/security', '/history',
  '/admin-account-info', '/admin-security', '/admin-history', '/admin-stats', '/admin-users',
];

// About and Contact are public pages, but a signed-in user reads them inside the shell
// like every other page, not under the old public top bar.
const INFO_PATHS = ['/about', '/contact'];
export const isInfoPath = (pathname) => INFO_PATHS.includes(pathname);

export const isPlatformPath = (pathname) =>
  PLATFORM_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));

export const isItemActive = (menuItem, pathname) =>
  menuItem.match.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix || pathname.startsWith(`${prefix}/`));

// The signed-in user as stored by the login flow; null when absent or corrupt.
export const readStoredUser = () => {
  try {
    const user = JSON.parse(localStorage.getItem('user'));
    return user && typeof user === 'object' ? user : null;
  } catch {
    return null;
  }
};

export const BREAKPOINTS = { mobile: 760, tablet: 1100 };

export const viewportMode = (width) =>
  width <= BREAKPOINTS.mobile ? 'mobile' : width <= BREAKPOINTS.tablet ? 'tablet' : 'desktop';
