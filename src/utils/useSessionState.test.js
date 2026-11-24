import { act, renderHook } from '@testing-library/react';
import useSessionState from './useSessionState.js';
import { clearSession } from './session.js';

beforeEach(() => sessionStorage.clear());

test('a value set on one visit is there on the next', () => {
  const first = renderHook(() => useSessionState('discover:selected', []));
  act(() => first.result.current[1](['a', 'b']));
  first.unmount();

  const second = renderHook(() => useSessionState('discover:selected', []));
  expect(second.result.current[0]).toEqual(['a', 'b']);
});

test('unreadable stored data falls back to the initial value', () => {
  sessionStorage.setItem('vf:discover:topic', '{not json');
  const { result } = renderHook(() => useSessionState('discover:topic', ''));
  expect(result.current[0]).toBe('');
});

test('signing out removes everything kept this way', () => {
  const { result } = renderHook(() => useSessionState('reel:job-1:rendered', null));
  act(() => result.current[1]({ reel: { reel_id: 'x' }, savedAt: 1 }));
  sessionStorage.setItem('unrelated', 'kept');

  clearSession();

  expect(sessionStorage.getItem('vf:reel:job-1:rendered')).toBeNull();
  expect(sessionStorage.getItem('unrelated')).toBe('kept');
});
