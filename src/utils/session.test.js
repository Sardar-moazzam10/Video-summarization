import { clearSession } from './session.js';

test('signing out removes credentials and the previous user\'s working state', () => {
  localStorage.setItem('user', '{"username":"sam"}');
  localStorage.setItem('access_token', 'a');
  localStorage.setItem('refresh_token', 'r');
  localStorage.setItem('searchedVideos', '[1]');
  ['searchedVideos', 'normalSearchQuery', 'selectedForMerge', 'keyword', 'results', 'keywordSelectedVideos']
    .forEach((key) => sessionStorage.setItem(key, 'x'));
  localStorage.setItem('vf-rail', '1');

  clearSession();

  ['user', 'access_token', 'refresh_token', 'searchedVideos'].forEach((key) => expect(localStorage.getItem(key)).toBeNull());
  expect(sessionStorage.length).toBe(0);
  // Device preferences are not account data and survive.
  expect(localStorage.getItem('vf-rail')).toBe('1');
});

test('dropping a tab\'s working state keeps the signed-in account', () => {
  const { clearTabWorkingState } = require('./session.js');
  localStorage.setItem('access_token', 'a');
  localStorage.setItem('user', '{"username":"alex"}');
  ['normalSearchQuery', 'selectedForMerge', 'results'].forEach((key) => sessionStorage.setItem(key, 'x'));

  clearTabWorkingState();

  expect(sessionStorage.length).toBe(0);
  expect(localStorage.getItem('access_token')).toBe('a');
  expect(localStorage.getItem('user')).toBe('{"username":"alex"}');
});
