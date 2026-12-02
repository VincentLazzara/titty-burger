// @vitest-environment jsdom
// vitest:saved_date_hover (WP-10.22, R-21, F6): after 2000 ms of continuous hover under a fine
// pointer, the saved date types in at the card's top left, one character each 18 ms; leaving
// cancels it before then and slides it out after; reduced motion fades it in whole; a touch
// screen (`hover: none`) never shows it. It sits after the pin and favorite marks and stops 56 px
// before the card's right edge.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Card } from '@/ui/library/Card';
import { PinsContext } from '@/ui/library/organize/pins';
import { savedLabel } from '@/ui/library/format';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { SAVED_DATE } from './SavedDate';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));

const NOW = new Date(2026, 10, 8, 15, 0).getTime();

function media({ fine = true, reduced = false } = {}) {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('prefers-reduced-motion') ? reduced : q.includes('pointer: fine') && fine,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(NOW);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(fields: Partial<Row> = {}, width = 260) {
  const item = {
    id: 'item-1',
    type: 'image',
    title: 'Monstera',
    created_at: new Date(2026, 10, 3, 9, 0).toISOString(),
    pin_key: 'a0',
    favorite: true,
    deleted_at: null,
    ...fields,
  } as Row;
  const app = {
    library: {
      assets: new Map(),
      products: new Map(),
      auctions: new Map(),
      index: { collections: [], memberships: new Map() },
    },
    organize: {},
    notify: vi.fn(),
    prefs: { collections: {} },
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
        <TipProvider>
          {/* A collection page, where pins show (WP-10.37). */}
          <PinsContext.Provider value>
            <Card
              item={item}
              width={width}
              height={300}
              selected={false}
              onPointer={vi.fn()}
              onOpen={vi.fn()}
            />
          </PinsContext.Provider>
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return document.querySelector<HTMLElement>('[data-item="item-1"]')!;
}

const caption = () => document.querySelector<HTMLElement>('[data-saved-date]');
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('the saved date on a long hover', () => {
  it('says today, yesterday, days ago up to six, then the date, with the year when not this one', () => {
    const at = (y: number, m: number, d: number) => new Date(y, m, d, 8).getTime();
    expect(savedLabel(at(2026, 10, 8), NOW)).toBe('Saved today');
    expect(savedLabel(at(2026, 10, 7), NOW)).toBe('Saved yesterday');
    expect(savedLabel(at(2026, 10, 5), NOW)).toBe('Saved 3 days ago');
    expect(savedLabel(at(2026, 10, 2), NOW)).toBe('Saved 6 days ago');
    expect(savedLabel(at(2026, 10, 1), NOW)).toBe('Saved Nov 1');
    expect(savedLabel(at(2025, 10, 3), NOW)).toBe('Saved Nov 3, 2025');
  });

  it('shows nothing before 2000 ms, then types one character each 18 ms', () => {
    media();
    const host = setup();
    fireEvent.mouseEnter(host);
    advance(SAVED_DATE.delayMs - 1);
    expect(caption()).toBeNull();
    advance(1);
    expect(caption()).not.toBeNull();
    const full = 'Saved 5 days ago';
    expect(caption()!.getAttribute('aria-label')).toBe(full);
    const typed = () => caption()!.querySelector('[data-typed]')!.textContent;
    expect(typed()!.length).toBeLessThanOrEqual(1);
    advance(SAVED_DATE.charMs * 4);
    expect(typed()).toBe(full.slice(0, 5));
    advance(SAVED_DATE.charMs * full.length);
    expect(typed()).toBe(full);
    expect(SAVED_DATE.charMs).toBe(18);
  });

  it('stays away from faces that print their saved date at the top (QA)', () => {
    media();
    // A quote's placard opens with "QUOTE · SAVED 2026.11.03"; a note's notepad with "NOV 3 · NOTE".
    for (const fields of [
      { id: 'item-1', type: 'text', title: null, body_md: 'Light is the first thing.' },
      { id: 'item-1', type: 'note', title: 'Packing list', body_md: 'socks' },
    ]) {
      const host = setup(fields);
      fireEvent.mouseEnter(host);
      advance(SAVED_DATE.delayMs + 500);
      expect(caption()).toBeNull();
      cleanup();
    }
  });

  it('leaving before 2000 ms cancels it; leaving after slides it out', () => {
    media();
    const host = setup();
    fireEvent.mouseEnter(host);
    advance(1500);
    fireEvent.mouseLeave(host);
    advance(1000);
    expect(caption()).toBeNull();
    // Continuous hover only: a new hover starts the 2000 ms again.
    fireEvent.mouseEnter(host);
    advance(1999);
    expect(caption()).toBeNull();
    advance(400);
    expect(caption()).not.toBeNull();
    fireEvent.mouseLeave(host);
    expect(caption()!.dataset.savedDate).toBe('out');
    advance(SAVED_DATE.outMs);
    expect(caption()).toBeNull();
  });

  it('fades in whole with reduced motion', () => {
    media({ reduced: true });
    const host = setup();
    fireEvent.mouseEnter(host);
    advance(2000);
    expect(caption()!.dataset.motion).toBe('fade');
    expect(caption()!.querySelector('[data-typed]')!.textContent).toBe('Saved 5 days ago');
  });

  it('never shows on a touch screen', () => {
    media({ fine: false });
    const host = setup();
    fireEvent.mouseEnter(host);
    advance(5000);
    expect(caption()).toBeNull();
  });

  it('sits after the pin and favorite marks and stops 56 px before the right edge', () => {
    media();
    const host = setup({}, 240);
    fireEvent.mouseEnter(host);
    advance(3000);
    const row = host.querySelector<HTMLElement>('[data-corner-row]')!;
    const kids = [...row.children].map((el) => (el as HTMLElement).dataset.mark ?? 'date');
    expect(kids).toEqual(['pin', 'favorite', 'date']);
    expect(row.style.maxWidth).toBe(`${240 - 56}px`);
    expect(caption()!.className).toMatch(/truncate|text-ellipsis/);
  });
});
