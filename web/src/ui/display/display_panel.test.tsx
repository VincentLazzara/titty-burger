// @vitest-environment jsdom
// vitest:display_panel (WP-10.23, 07 §4.4, R-16, R-17): Display settings are kept per view over a
// default; "Use everywhere" shows only when the view has its own and then drops every view's own;
// ⌘L opens the Layout panel and Esc closes it with the focus back on its button; the card size
// follows a pinch, + and −, and the Size slider, always within 140–560; List has its density.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PREFS,
  displayEverywhere,
  displayFor,
  withDisplay,
  type Prefs,
} from '@/prefs/prefs';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { itemEntries } from '@/ui/layout/entries';
import { LibraryLayout } from '@/ui/layout/LibraryLayout';
import { DisplayBar } from './DisplayBar';
import { AUCTION_LAYOUTS } from './settings';

vi.mock('@/ui/library/drag', () => ({ useCardDragProps: () => ({}) }));
vi.mock('@/ui/library/useViewport', () => ({
  useViewport: () => ({ top: 0, height: 800, width: 1200 }),
}));
vi.mock('@/ui/library/Card', () => ({
  cardHeight: () => 200,
  Card: ({ item }: { item: Row }) => <div data-card={item.id} />,
}));

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', RO);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const items = Array.from(
  { length: 6 },
  (_, i) => ({ id: `i${i}`, type: 'image', created_at: '2026-11-01T00:00:00Z' }) as unknown as Row,
);

let latest: Prefs;

function Harness({
  viewKey = 'home',
  layout = false,
  lots = false,
}: {
  viewKey?: string;
  layout?: boolean;
  lots?: boolean;
}) {
  const [prefs, setPrefsState] = useState<Prefs>(DEFAULT_PREFS);
  latest = prefs;
  const app = {
    prefs,
    setPrefs: (u: (p: Prefs) => Prefs) => setPrefsState((p) => u(p)),
    setDisplay: (key: string, patch: object) => setPrefsState((p) => withDisplay(p, key, patch)),
    useEverywhere: (key: string) => setPrefsState((p) => displayEverywhere(p, key)),
    notify: vi.fn(),
    calendar: { timeZone: 'UTC', firstWeekday: 2 },
    library: { assets: new Map() },
  } as unknown as AppState;
  return (
    <AppContext.Provider value={app}>
      <TipProvider>
        {layout && (
          <LibraryLayout
            entries={itemEntries(items)}
            display={displayFor(prefs, viewKey)}
            viewKey={viewKey}
            selection={new Set()}
            onOpen={() => {}}
            onCardClick={() => {}}
            scroller={{ current: null }}
          />
        )}
        {lots ? (
          <DisplayBar viewKey={viewKey} sorts={false} layouts={AUCTION_LAYOUTS} dates={false} />
        ) : (
          <DisplayBar viewKey={viewKey} />
        )}
      </TipProvider>
    </AppContext.Provider>
  );
}

const layoutButton = () => screen.getByRole('button', { name: 'Layout' });
const panel = () => document.querySelector('[data-display-panel]');
const tile = (name: string) => screen.getByRole('radio', { name });

function openPanel() {
  fireEvent.click(layoutButton());
  expect(panel()).not.toBeNull();
}

describe('the Display panel', () => {
  it('keeps settings per view over a default', () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(tile('Justified'));
    expect(latest.display.home.layout).toBe('justified');
    // Justified takes its own gap (R-15) since the gap was not changed by hand.
    expect(latest.display.home.gap).toBe(10);
    expect(displayFor(latest, 'type:images').layout).toBe('masonry');
    expect(latest.display.default).toBeUndefined();
  });

  it('shows "Use everywhere" only with an override, and it clears every override', () => {
    render(<Harness />);
    openPanel();
    expect(screen.queryByRole('button', { name: 'Use everywhere' })).toBeNull();
    fireEvent.click(tile('Grid'));
    const everywhere = screen.getByRole('button', { name: 'Use everywhere' });
    fireEvent.click(everywhere);
    expect(Object.keys(latest.display)).toEqual(['default']);
    expect(latest.display.default.layout).toBe('grid');
    expect(displayFor(latest, 'tag:shoes').layout).toBe('grid');
    expect(screen.queryByRole('button', { name: 'Use everywhere' })).toBeNull();
  });

  it('opens with ⌘L and closes with Esc, the focus back on its button', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame'] });
    render(<Harness />);
    expect(panel()).toBeNull();
    fireEvent.keyDown(window, { key: 'l', metaKey: true });
    expect(panel()).not.toBeNull();
    expect(layoutButton().hasAttribute('data-open')).toBe(true);
    // The chosen tile has the focus; the arrow keys move along the tiles.
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(document.activeElement).toBe(tile('Masonry'));
    fireEvent.keyDown(tile('Masonry'), { key: 'ArrowRight' });
    expect(latest.display.home.layout).toBe('justified');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(panel()).toBeNull();
    // The focus goes back once the panel has gone (Radix restores it after a tick).
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(document.activeElement).toBe(layoutButton());
    // ⌘L again opens it, and again closes it.
    fireEvent.keyDown(window, { key: 'l', metaKey: true });
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(window, { key: 'l', metaKey: true });
    expect(panel()).toBeNull();
  });

  it('sizes cards with a pinch, + and −, and the slider, within 140–560', () => {
    vi.useFakeTimers();
    render(<Harness layout />);
    const grid = document.querySelector<HTMLElement>('[data-library-layout]')!;
    const size = () => Number(grid.dataset.size);
    expect(size()).toBe(260);
    // A pinch out: the cards grow at once, the settings take it when the gesture rests.
    act(() => {
      grid.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true }),
      );
    });
    expect(size()).toBe(281);
    expect(latest.display.home).toBeUndefined();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(latest.display.home.size).toBe(281);
    // A wheel without ctrl scrolls; it does not size.
    act(() => {
      grid.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    });
    expect(size()).toBe(281);
    // + and − with the grid focused.
    fireEvent.keyDown(grid, { key: '-' });
    expect(size()).toBe(260);
    for (let i = 0; i < 40; i++) fireEvent.keyDown(grid, { key: '+' });
    expect(size()).toBe(560);
    // With a modifier, + is the browser's zoom, not ours.
    fireEvent.keyDown(grid, { key: '-', metaKey: true });
    expect(size()).toBe(560);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(latest.display.home.size).toBe(560);
    // The slider: its ends are the limits.
    openPanel();
    const slider = screen.getAllByRole('slider', { name: 'Size' })[0];
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(latest.display.home.size).toBe(140);
    expect(size()).toBe(140);
    fireEvent.keyDown(slider, { key: 'End' });
    expect(latest.display.home.size).toBe(560);
  });

  it('gives Auctions the layouts without Film, Sort or date stamps (WP-10.37)', () => {
    render(<Harness viewKey="auctions" lots />);
    expect(screen.queryByRole('button', { name: 'Sort' })).toBeNull();
    openPanel();
    expect(
      screen
        .getAllByRole('radio')
        .filter((r) => r.hasAttribute('data-layout-tile'))
        .map((r) => r.getAttribute('data-layout-tile')),
    ).toEqual(['grid', 'masonry', 'justified', 'list']);
    expect(screen.queryByRole('radio', { name: 'Newest first' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Date stamps' })).toBeNull();
    // It starts on Grid (big cards); another layout is its own.
    expect(tile('Grid').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(tile('Masonry'));
    expect(latest.display.auctions.layout).toBe('masonry');
    expect(screen.getAllByRole('slider', { name: 'Size' }).length).toBeGreaterThan(0);
  });

  it('offers Compact and Comfortable for List, and no size', () => {
    render(<Harness />);
    openPanel();
    fireEvent.click(tile('List'));
    expect(screen.queryByRole('slider', { name: 'Size' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(latest.display.home.list).toBe('compact');
    // Film has its grouping and no date stamps switch.
    fireEvent.click(tile('Film'));
    expect(screen.getByRole('radio', { name: 'By month' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Date stamps' })).toBeNull();
    fireEvent.click(tile('Masonry'));
    fireEvent.click(screen.getByRole('switch', { name: 'Date stamps' }));
    expect(latest.display.home.dates).toBe(false);
  });
});
