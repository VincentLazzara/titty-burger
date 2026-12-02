// @vitest-environment jsdom
// vitest:route_shared (WP-10.30 integration, contract C7): every useRoute() sees one route. A go()
// from any component reaches the library screen's route too, so a stack tile or sheet can navigate
// with the hook instead of writing location.hash itself.
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useRoute } from './route';

afterEach(() => history.replaceState(null, '', '#/'));

describe('useRoute', () => {
  it("shares one route: a go() from one hook moves every other hook's route", () => {
    history.replaceState(null, '', '#/');
    const screen = renderHook(() => useRoute());
    const tile = renderHook(() => useRoute());
    act(() => tile.result.current[1]({ ...tile.result.current[0], stack: 's1' }));
    expect(location.hash).toBe('#/?stack=s1');
    expect(screen.result.current[0].stack).toBe('s1');
    expect(tile.result.current[0].stack).toBe('s1');
  });

  it('a replace also reaches every hook, and a hashchange still does', () => {
    history.replaceState(null, '', '#/');
    const a = renderHook(() => useRoute());
    const b = renderHook(() => useRoute());
    act(() => b.result.current[1]({ ...b.result.current[0], item: 'i1' }, true));
    expect(a.result.current[0].item).toBe('i1');
    act(() => {
      history.replaceState(null, '', '#/trash');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(a.result.current[0].scope.kind).toBe('trash');
    expect(b.result.current[0].scope.kind).toBe('trash');
  });
});
