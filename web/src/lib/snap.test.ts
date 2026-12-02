// @vitest-environment jsdom
// vitest:snap (round 3, v2-grid): boxes are drawn with both edges on device pixels, whatever the
// fraction their container starts at, at DPR 1, 2 and the zoomed ones (1.5, 2.2); a box already on
// the grid is drawn where the model put it; and a container is measured again when something
// around it changes, never mid-slide.
import { act, cleanup, render } from '@testing-library/react';
import { createElement, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ON_GRID,
  SETTLE_MS,
  originOf,
  pagePosition,
  snap,
  snapBox,
  useSnapOrigin,
  type SnapOrigin,
} from './snap';

const whole = (v: number, dpr: number) => Math.abs(v * dpr - Math.round(v * dpr)) < 1e-6;

describe('snap', () => {
  it('rounds to the nearest device pixel', () => {
    expect(snap(46.08, 1)).toBe(46);
    expect(snap(294.078125, 2)).toBe(294);
    expect(snap(0.75, 2)).toBe(1);
    expect(snap(0.24, 2)).toBe(0);
    expect(snap(169.2, 1)).toBe(169);
    expect(snap(10.4, 1.5)).toBeCloseTo(10 + 2 / 3, 10);
  });

  it('treats a DPR it cannot use as 1', () => {
    expect(snap(4.6, 0)).toBe(5);
    expect(snap(4.6, Number.NaN)).toBe(5);
  });
});

describe('originOf', () => {
  it('keeps only the part past the nearest device pixel', () => {
    const o = originOf(294.078125, 169.1875, 2);
    expect(o.x).toBeCloseTo(0.078125, 10);
    expect(o.y).toBeCloseTo(0.1875, 10);
    expect(o.dpr).toBe(2);
    // The tears investigation's numbers at 1440 px: x + 0.078 and y 139.797.
    const tears = originOf(294.078, 139.797, 1);
    expect(tears.x).toBeCloseTo(0.078, 10);
    expect(tears.y).toBeCloseTo(-0.203, 10);
  });
});

describe('snapBox', () => {
  it('draws a whole box in an off-grid container on whole device pixels', () => {
    // Chrome at 1440 px on #/type/bookmarks before the fix: the container at (294.0781, 169.1875).
    for (const dpr of [1, 2]) {
      const page = { x: 294.078125, y: 169.1875 };
      const origin = originOf(page.x, page.y, dpr);
      const box = snapBox({ x: 280, y: 258, w: 258, h: 236 }, origin);
      expect(whole(page.x + box.x, dpr)).toBe(true);
      expect(whole(page.y + box.y, dpr)).toBe(true);
      expect(whole(page.x + box.x + box.w, dpr)).toBe(true);
      expect(whole(page.y + box.y + box.h, dpr)).toBe(true);
      expect(box.w).toBe(258);
      expect(box.h).toBe(236);
    }
  });

  it('leaves a box in a container on the grid where the model put it', () => {
    expect(snapBox({ x: 280, y: 0, w: 258, h: 236 }, ON_GRID)).toEqual({
      x: 280,
      y: 0,
      w: 258,
      h: 236,
    });
    expect(snapBox({ x: 12.5, y: 3, w: 100, h: 50.5 }, { x: 0, y: 0, dpr: 2 })).toEqual({
      x: 12.5,
      y: 3,
      w: 100,
      h: 50.5,
    });
  });

  it('puts both edges on the grid at any DPR and moves each by at most half a device pixel', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (const dpr of [1, 1.5, 2, 2.2, 3]) {
      for (let i = 0; i < 400; i++) {
        const page = { x: random() * 2000, y: random() * 9000 };
        const origin = originOf(page.x, page.y, dpr);
        const model = {
          x: Math.round(random() * 1600 * 4) / 4,
          y: Math.round(random() * 8000 * 4) / 4,
          w: 1 + Math.round(random() * 600 * 4) / 4,
          h: 1 + Math.round(random() * 600 * 4) / 4,
        };
        const box = snapBox(model, origin);
        const half = 0.5 / dpr + 1e-9;
        expect(whole(origin.x + box.x, dpr), `left at DPR ${dpr}`).toBe(true);
        expect(whole(origin.y + box.y, dpr), `top at DPR ${dpr}`).toBe(true);
        expect(whole(origin.x + box.x + box.w, dpr), `right at DPR ${dpr}`).toBe(true);
        expect(whole(origin.y + box.y + box.h, dpr), `bottom at DPR ${dpr}`).toBe(true);
        expect(Math.abs(origin.x + box.x - (origin.x + model.x))).toBeLessThanOrEqual(half);
        expect(Math.abs(origin.y + box.y - (origin.y + model.y))).toBeLessThanOrEqual(half);
        expect(Math.abs(box.w - model.w)).toBeLessThanOrEqual(2 * half);
        expect(Math.abs(box.h - model.h)).toBeLessThanOrEqual(2 * half);
      }
    }
  });
});

describe('pagePosition', () => {
  it('adds the scroll offsets around the element, so scrolling does not change it', () => {
    const outer = document.createElement('div');
    const strip = document.createElement('div');
    const el = document.createElement('div');
    outer.append(strip);
    strip.append(el);
    document.body.append(outer);
    Object.defineProperty(outer, 'scrollTop', { value: 1332 });
    Object.defineProperty(strip, 'scrollLeft', { value: 240 });
    el.getBoundingClientRect = () => ({ left: 54.078125, top: -733.8125 }) as DOMRect;
    expect(pagePosition(el)).toEqual({ x: 294.078125, y: 598.1875 });
    outer.remove();
  });
});

describe('useSnapOrigin', () => {
  let rect = { left: 0, top: 0 };
  let seen: SnapOrigin[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    rect = { left: 294.078125, top: 169.1875 };
    seen = [];
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ ...rect, right: 0, bottom: 0, width: 0, height: 0 }) as DOMRect,
    );
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function Probe() {
    const ref = useRef<HTMLDivElement>(null);
    const origin = useSnapOrigin(ref);
    seen.push(origin);
    return createElement('div', { ref });
  }

  it('measures where its container starts before the first paint', () => {
    render(createElement(Probe));
    const last = seen[seen.length - 1];
    expect(last.x).toBeCloseTo(0.078125, 10);
    expect(last.y).toBeCloseTo(0.1875, 10);
  });

  it('measures again once the window has settled after a resize, not on every event', () => {
    render(createElement(Probe));
    const renders = seen.length;
    rect = { left: 280.765625, top: 169.2 };
    act(() => {
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(SETTLE_MS / 2);
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(SETTLE_MS / 2);
    });
    expect(seen.length).toBe(renders);
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS);
    });
    const last = seen[seen.length - 1];
    expect(last.x).toBeCloseTo(-0.234375, 10);
    expect(last.y).toBeCloseTo(0.2, 10);
  });

  it('measures again when anything around it changes size (the text above it grew)', () => {
    const observers: { cb: () => void; els: Element[] }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        els: Element[] = [];
        constructor(cb: () => void) {
          observers.push({ cb, els: this.els });
        }
        observe(el: Element) {
          this.els.push(el);
        }
        disconnect() {}
      },
    );
    const { container } = render(createElement(Probe));
    // It watches its own box and every box around it, up to the page.
    expect(observers[0].els).toContain(container);
    expect(observers[0].els).toContain(document.body);
    rect = { left: 294.078125, top: 210.6 };
    act(() => {
      observers[0].cb();
      vi.advanceTimersByTime(SETTLE_MS);
    });
    expect(seen[seen.length - 1].y).toBeCloseTo(-0.4, 10);
  });

  it('measures again when an element around it changes its attributes (a page that makes room)', async () => {
    // The page's dock turning on (`.page-root[data-dock]`) moved the page sideways by a margin
    // without changing any size, so no resize was seen (e2e:web_pixel_grid, Sheet at 1513 px).
    const { container } = render(createElement(Probe));
    rect = { left: 297.5 + 52, top: 263 };
    await act(async () => {
      container.setAttribute('data-dock', 'reserve');
      await Promise.resolve();
      vi.advanceTimersByTime(SETTLE_MS);
    });
    expect(seen[seen.length - 1].x).toBeCloseTo(-0.5, 10);
  });

  it('waits for a slide of an element around it to end before it measures', async () => {
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const slide = {
      playState: 'running',
      finished,
      effect: {
        target: document.body,
        pseudoElement: null,
        getComputedTiming: () => ({ endTime: 260 }),
      },
    };
    (document as { getAnimations?: () => unknown[] }).getAnimations = () => [slide];
    try {
      rect = { left: 300.5, top: 100.5 };
      render(createElement(Probe));
      // Mid-slide it keeps what it had: the box on the screen is not where the card will rest.
      expect(seen[seen.length - 1]).toEqual(ON_GRID);
      slide.playState = 'finished';
      rect = { left: 300.25, top: 100 };
      await act(async () => {
        finish();
        for (let i = 0; i < 5; i++) await Promise.resolve();
        vi.advanceTimersByTime(SETTLE_MS);
      });
      expect(seen[seen.length - 1].x).toBeCloseTo(0.25, 10);
      expect(seen[seen.length - 1].y).toBeCloseTo(0, 10);
    } finally {
      delete (document as { getAnimations?: unknown }).getAnimations;
    }
  });

  it('measures again when the DPR changes (a zoom, another screen)', () => {
    const listeners: (() => void)[] = [];
    vi.stubGlobal('matchMedia', (q: string) => ({
      media: q,
      addEventListener: (_: string, cb: () => void) => listeners.push(cb),
      removeEventListener: () => {},
    }));
    rect = { left: 294.5, top: 100 };
    render(createElement(Probe));
    // At DPR 1 half a pixel is off the grid (it rounds up, so the box moves back half a pixel).
    expect(seen[seen.length - 1].x).toBeCloseTo(-0.5, 10);
    vi.stubGlobal('devicePixelRatio', 2);
    act(() => {
      listeners[listeners.length - 1]();
      vi.advanceTimersByTime(SETTLE_MS);
    });
    // At DPR 2 it is a whole device pixel.
    expect(seen[seen.length - 1]).toEqual({ x: 0, y: 0, dpr: 2 });
  });
});
