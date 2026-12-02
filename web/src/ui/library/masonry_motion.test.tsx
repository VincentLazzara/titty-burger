// @vitest-environment jsdom
// The living grid's arrivals and departures (WP-10.13, ADR-0013 §4; phase-1 review). A card that
// fades out is inert (no tap, no Tab) while it fades; a card that arrives outside the rendered
// window just appears when the user later scrolls to it, without a late pop-in.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { Masonry, type Mover } from './Masonry';

const viewport = vi.hoisted(() => ({ top: 0, height: 800, width: 900 }));

vi.mock('./drag', () => ({ useCardDragProps: () => ({}) }));
vi.mock('./useViewport', () => ({ useViewport: () => ({ ...viewport }) }));
vi.mock('./Card', () => ({
  cardHeight: () => 200,
  Card: ({ item }: { item: Row }) => (
    <div data-card={item.id}>
      <button type="button">{item.id}</button>
    </div>
  ),
}));

let clock = 0;
beforeEach(() => {
  clock = 0;
  Object.assign(viewport, { top: 0, height: 800, width: 900 });
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const items = (ids: string[]) => ids.map((id) => ({ id, type: 'image' }) as Row);
const range = (n: number) => Array.from({ length: n }, (_, i) => `i${i}`);

function grid(initial: Row[]) {
  const app = { library: { assets: new Map() } } as unknown as AppState;
  const nav = { current: null as Mover | null };
  const scroller = { current: null };
  const view = (rows: Row[]) => (
    <AppContext.Provider value={app}>
      <Masonry
        items={rows}
        selection={new Set()}
        onPointer={() => {}}
        onOpen={() => {}}
        scroller={scroller}
        cardWidth={200}
        nav={nav}
      />
    </AppContext.Provider>
  );
  const out = render(view(initial));
  return { ...out, show: (rows: Row[]) => out.rerender(view(rows)) };
}

const cell = (id: string) => document.querySelector(`[data-card="${id}"]`);
const wrapperOf = (id: string) => cell(id)?.parentElement ?? null;

describe('the living grid', () => {
  it('keeps a card that fades out away from taps and Tab', () => {
    const g = grid(items(range(4)));
    clock = 2_000;
    g.show(items(range(3)));
    const ghost = cell('i3')!;
    expect(ghost).not.toBeNull();
    expect(ghost.closest('[inert]')).not.toBeNull();
    expect(ghost.closest('[aria-hidden]')).not.toBeNull();
    // Live cards are not inert.
    expect(cell('i0')!.closest('[inert]')).toBeNull();
    // Touch screens show hover bars with pointer events on; a fading card turns them off.
    const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
    expect(css).toMatch(/\.card-leave \*[^{]*\{[^}]*pointer-events: none !important/);
  });

  it('pops in a card that arrives in view, and only shows one that arrives out of view', () => {
    const g = grid(items(range(40)));
    clock = 2_000;
    // Arrives at the top, in view.
    g.show(items(['new-top', ...range(40)]));
    expect(wrapperOf('new-top')!.className).toBe('card-arrive');
    // Arrives at the end, below the rendered window.
    const all = [...items(['new-top', ...range(40)]), ...items(['new-end'])];
    g.show(all);
    expect(cell('new-end')).toBeNull();
    clock = 9_000;
    g.show([...all]);
    // Scrolled to much later: it is just there.
    viewport.top = 2_000;
    g.show([...all]);
    expect(cell('new-end')).not.toBeNull();
    expect(wrapperOf('new-end')!.className).not.toMatch(/card-arrive/);
  });
});
