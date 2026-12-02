// @vitest-environment jsdom
// vitest:board_fit (WP-10.16, review of the whiteboards): a board opens on what it holds, inside
// the room its toolbars leave (below the top toolbar and its hint, above the zoom bar), on a
// phone too; a view the user left that shows everything is kept. An item's index card is drawn
// in the board's light or dark, and a new theme makes a new card.
import { describe, expect, it } from 'vitest';
import type { BoardElement } from '@/core/page/board';
import { pictureKey } from './files';
import { firstContent, fitView, sceneBounds, scrollFor, viewShows, type Insets } from './scene';

type Placed = BoardElement & { x: number; y: number; width: number; height: number };
const el = (id: string, x: number, y: number, width: number, height: number): Placed =>
  ({ id, type: 'image', version: 1, x, y, width, height }) as Placed;

/** The box an element has on the screen at this scroll and zoom (Excalidraw's maths). */
function onScreen(
  e: { x: number; y: number; width: number; height: number },
  v: { scrollX: number; scrollY: number; zoom: number },
) {
  return {
    left: (e.x + v.scrollX) * v.zoom,
    top: (e.y + v.scrollY) * v.zoom,
    right: (e.x + e.width + v.scrollX) * v.zoom,
    bottom: (e.y + e.height + v.scrollY) * v.zoom,
  };
}

const DESK: Insets = { top: 92, right: 16, bottom: 64, left: 16 };

describe('board fit', () => {
  it('bounds the live elements only', () => {
    const els = [
      el('a', 0, 0, 100, 50),
      el('b', 300, 200, 40, 40),
      { ...el('c', -999, 0, 1, 1), isDeleted: true },
    ];
    expect(sceneBounds(els)).toEqual({ x: 0, y: 0, width: 340, height: 240 });
    expect(sceneBounds([])).toBeNull();
  });

  it('bounds an arrow or stroke drawn up and to the left by its points', () => {
    // Excalidraw keeps width and height positive; the points run back from x, y.
    const arrow = {
      ...el('a', 100, 100, 80, 60),
      type: 'arrow',
      points: [
        [0, 0],
        [-80, -60],
      ],
    } as unknown as Placed;
    expect(sceneBounds([arrow])).toEqual({ x: 20, y: 40, width: 80, height: 60 });
  });

  it('bounds a turned element by its turned corners', () => {
    // A 100 × 20 bar turned a quarter stands 20 wide and 100 tall about its centre (50, 10).
    const bar = { ...el('b', 0, 0, 100, 20), angle: Math.PI / 2 } as unknown as Placed;
    const b = sceneBounds([bar])!;
    expect(b.x).toBeCloseTo(40);
    expect(b.y).toBeCloseTo(-40);
    expect(b.width).toBeCloseTo(20);
    expect(b.height).toBeCloseTo(100);
  });

  it('puts the content inside the room below the toolbar, centred, at no more than 100%', () => {
    const size = { width: 900, height: 436 };
    const card = el('card', 40, 30, 240, 150);
    const v = fitView(sceneBounds([card])!, size, DESK);
    expect(v.zoom).toBe(1);
    const box = onScreen(card, v);
    expect(box.top).toBeGreaterThanOrEqual(DESK.top);
    expect(box.bottom).toBeLessThanOrEqual(size.height - DESK.bottom);
    expect(Math.round((box.left + box.right) / 2)).toBe(450);
  });

  it('zooms out so a wide board fits a phone', () => {
    const size = { width: 358, height: 436 };
    const els = [el('a', 0, 0, 240, 150), el('b', 600, 40, 240, 150)];
    const v = fitView(sceneBounds(els)!, size, { top: 72, right: 12, bottom: 96, left: 12 });
    expect(v.zoom).toBeLessThan(1);
    for (const e of els) {
      const box = onScreen(e, v);
      expect(box.left).toBeGreaterThanOrEqual(12 - 0.5);
      expect(box.right).toBeLessThanOrEqual(358 - 12 + 0.5);
      expect(box.top).toBeGreaterThanOrEqual(72 - 0.5);
    }
  });

  it('keeps a saved view only while it shows everything in the room', () => {
    const size = { width: 900, height: 436 };
    const card = el('card', 0, 0, 240, 150);
    const bounds = sceneBounds([card])!;
    // Centred on the card at 100%: the card sits in the middle, clear of the toolbar.
    expect(viewShows({ x: 120, y: 75, zoom: 1 }, bounds, size, DESK)).toBe(true);
    // The view of a 900 px board, now 358 px wide: the card runs off the left edge.
    expect(viewShows({ x: 120, y: 75, zoom: 1 }, bounds, { width: 200, height: 436 }, DESK)).toBe(
      false,
    );
    // The card's top under the toolbar.
    expect(viewShows({ x: 120, y: 160, zoom: 1 }, bounds, size, DESK)).toBe(false);
    // scrollFor is the inverse the check uses.
    expect(scrollFor({ x: 120, y: 75, zoom: 1 }, size)).toEqual({ scrollX: 330, scrollY: 143 });
  });

  it('makes a dark index card for a dark board, and a new one when the theme changes', () => {
    const item = { id: 'i1', type: 'bookmark', title: 'Tram 28', updated_at: '2026-11-01' };
    const light = pictureKey('i1', item as never, [], 'light');
    const dark = pictureKey('i1', item as never, [], 'dark');
    expect(dark).not.toBe(light);
    // A picture of the item's own is the same in both.
    const asset = {
      id: 'a1',
      role: 'original',
      state: 'uploaded',
      mime: 'image/png',
      sha256: 'ab',
      deleted_at: null,
    };
    expect(pictureKey('i1', item as never, [asset as never], 'dark')).toBe(
      pictureKey('i1', item as never, [asset as never], 'light'),
    );
  });
});

describe('first content', () => {
  it('fits a board whose first elements arrive from elsewhere, and keeps that view unsaved', () => {
    expect(firstContent({ touched: false, hasView: false })).toEqual({ fit: true, save: false });
  });

  it('never moves the canvas under the first shape the user draws, and keeps their view', () => {
    expect(firstContent({ touched: true, hasView: false })).toEqual({ fit: false, save: true });
  });

  it('leaves a board with a view of its own as it is', () => {
    expect(firstContent({ touched: true, hasView: true })).toEqual({ fit: false, save: false });
    expect(firstContent({ touched: false, hasView: true })).toEqual({ fit: true, save: false });
  });
});
