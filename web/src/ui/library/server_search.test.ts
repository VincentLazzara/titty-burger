// @vitest-environment jsdom
// vitest:server_search (WP-10.4): server hits belong to the search that asked for them; a changed
// search never shows the previous search's hits while its own answer is on the way.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserCalendar } from '@/core/calendar';
import { resolveSearch, type Resolved } from '@/core/chips';
import { useServerSearch } from './useServerSearch';

const cal = browserCalendar();
const search = (text: string) => resolveSearch([], text, Date.now(), cal);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('server search', () => {
  it('drops the previous hits as soon as the search changes', async () => {
    const answers: Record<string, string[]> = { lamp: ['a'], chair: ['b'] };
    const rpc = vi.fn(async (p: Record<string, unknown>) => ({
      results: (answers[p.query as string] ?? []).map((item_id) => ({ item_id })),
    }));
    const { result, rerender } = renderHook(
      ({ resolved }: { resolved: Resolved | null }) =>
        useServerSearch({ resolved, online: true, rpc, trash: false, known: () => true }),
      { initialProps: { resolved: search('lamp') as Resolved | null } },
    );
    await act(async () => void vi.advanceTimersByTime(300));
    expect([...(result.current.server?.ids ?? [])]).toEqual(['a']);
    expect(result.current.coverage).toBe('browser_and_server');

    rerender({ resolved: search('chair') });
    expect(result.current.server).toBeNull();
    expect(result.current.coverage).toBe('browser');
    await act(async () => void vi.advanceTimersByTime(300));
    expect([...(result.current.server?.ids ?? [])]).toEqual(['b']);

    rerender({ resolved: null });
    expect(result.current).toEqual({ server: null, coverage: null });
  });

  it('says when the search ran only in this browser', async () => {
    const rpc = vi.fn(async () => {
      throw new Error('down');
    });
    const resolved = search('lamp');
    const known = () => true;
    const { result, rerender } = renderHook(
      ({ online }: { online: boolean }) =>
        useServerSearch({ resolved, online, rpc, trash: false, known }),
      { initialProps: { online: true } },
    );
    await act(async () => void vi.advanceTimersByTime(300));
    expect(result.current.coverage).toBe('server_unavailable');
    rerender({ online: false });
    expect(result.current.coverage).toBe('offline');
  });
});
