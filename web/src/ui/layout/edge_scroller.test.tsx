// @vitest-environment jsdom
// vitest:edge_scroller (WP-10.23, C12; audit #20): arrows show only where the strip continues and
// only under a fine pointer (none on touch), the arrow keys scroll it or move along its items,
// and items snap to the start unless snapping is off.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EdgeScroller } from './EdgeScroller';

const metrics = { scrollWidth: 2000, clientWidth: 800 };
let fine = true;

beforeEach(() => {
  fine = true;
  Object.assign(metrics, { scrollWidth: 2000, clientWidth: 800 });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('pointer: fine') ? fine : false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(
    () => metrics.scrollWidth,
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(
    () => metrics.clientWidth,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function strip(props: Partial<Parameters<typeof EdgeScroller>[0]> = {}) {
  const out = render(
    <EdgeScroller label="Collections" {...props}>
      {Array.from({ length: 8 }, (_, i) => (
        <button key={i} type="button" data-n={i}>
          {i}
        </button>
      ))}
    </EdgeScroller>,
  );
  const track = out.container.querySelector<HTMLDivElement>('[role="group"]')!;
  const root = out.container.querySelector<HTMLElement>('[data-edge-scroller]')!;
  const arrow = (side: 'start' | 'end') =>
    out.container.querySelector<HTMLElement>(`.edge-arrow[data-side="${side}"]`);
  const scrollTo = (left: number) => {
    track.scrollLeft = left;
    act(() => {
      fireEvent.scroll(track);
    });
  };
  return { ...out, track, root, arrow, scrollTo };
}

describe('the edge scroller', () => {
  it('shows an arrow and a fade only where the strip continues', () => {
    const s = strip();
    expect(s.track.getAttribute('aria-label')).toBe('Collections');
    // At the start: more to the right only.
    expect(s.arrow('end')!.hasAttribute('data-hidden')).toBe(false);
    expect(s.arrow('start')!.hasAttribute('data-hidden')).toBe(true);
    expect(s.root.hasAttribute('data-fade-end')).toBe(true);
    expect(s.root.hasAttribute('data-fade-start')).toBe(false);
    s.scrollTo(600);
    expect(s.arrow('start')!.hasAttribute('data-hidden')).toBe(false);
    expect(s.arrow('end')!.hasAttribute('data-hidden')).toBe(false);
    s.scrollTo(1200);
    expect(s.arrow('end')!.hasAttribute('data-hidden')).toBe(true);
    expect(s.root.hasAttribute('data-fade-end')).toBe(false);
  });

  it('has no arrows when everything fits, or on a touch screen', () => {
    metrics.scrollWidth = 800;
    const s = strip();
    expect(s.arrow('end')!.hasAttribute('data-hidden')).toBe(true);
    expect(s.root.hasAttribute('data-fade-end')).toBe(false);
    cleanup();
    fine = false;
    metrics.scrollWidth = 2000;
    const touch = strip();
    expect(touch.arrow('end')).toBeNull();
    expect(touch.arrow('start')).toBeNull();
    // The fade still says there is more.
    expect(touch.root.hasAttribute('data-fade-end')).toBe(true);
  });

  it('scrolls with the arrow buttons and the arrow keys', () => {
    const s = strip();
    const by = vi.fn();
    s.track.scrollBy = by as unknown as typeof s.track.scrollBy;
    fireEvent.click(s.arrow('end')!);
    expect(by.mock.calls[0][0].left).toBeGreaterThan(0);
    fireEvent.keyDown(s.track, { key: 'ArrowLeft' });
    expect(by.mock.calls[1][0].left).toBeLessThan(0);
    // With an item focused, the arrow keys move to the next item.
    const first = s.container.querySelector<HTMLElement>('[data-n="0"]')!;
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement?.getAttribute('data-n')).toBe('1');
  });

  it('snaps unless told not to', () => {
    expect(strip().track.style.scrollSnapType).toBe('x mandatory');
    cleanup();
    expect(strip({ snap: false }).track.style.scrollSnapType).toBe('none');
  });
});
