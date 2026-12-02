// @vitest-environment jsdom
// vitest:board_selection_bar, the selection's glass bar on a whiteboard (the user, 2026-11-29:
// "Tapping on text to change the font or editing text is absolutely fucking atrocious", "drag
// select text, edit all of them together. Then easy grouping"). For text it offers the font from
// the board's set, S/M/L/XL and the alignment, pressing what the selected texts share; ink and
// paper in one colour menu; Group for several elements and Ungroup for one group, with their keys;
// Open for one pinned item. Its presses never take the focus from text being typed. It stands
// above the selection, else below, else at the board's top, and stays inside the board. It never
// covers the board's title or its dock (round 2).
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SelectionInfo } from './notes';
import { barBox, barPlace, SelectionBar, type SelectionBarProps } from './SelectionBar';

afterEach(cleanup);

const none: SelectionInfo = {
  count: 0,
  texts: [],
  papers: [],
  inks: [],
  item: null,
  groupable: false,
  ungroupable: false,
  font: null,
  size: null,
  align: null,
};

function bar(info: Partial<SelectionInfo>, more: Partial<SelectionBarProps> = {}) {
  const props: SelectionBarProps = {
    info: { ...none, ...info },
    place: { left: 150, top: 112, right: 250, bottom: 140 },
    container: null,
    onFont: vi.fn(),
    onSize: vi.fn(),
    onAlign: vi.fn(),
    onInk: vi.fn(),
    onPaper: vi.fn(),
    onGroup: vi.fn(),
    onUngroup: vi.fn(),
    onOpen: vi.fn(),
    ...more,
  };
  const view = render(<SelectionBar {...props} />);
  return { ...view, props };
}

describe('the selection bar', () => {
  it('offers the font, the sizes and the alignment for text, pressing what the texts share', () => {
    const { props } = bar({ count: 3, texts: ['a', 'b', 'c'], font: 6, size: 28, align: 'left' });
    const toolbar = screen.getByRole('toolbar', { name: '3 elements selected' });
    expect(toolbar.getAttribute('data-count')).toBe('3');
    expect(screen.getByRole('button', { name: 'Font' }).textContent).toBe('Sans');
    const sizes = screen.getByRole('group', { name: 'Size' });
    const pressed = [...sizes.querySelectorAll('button')].map((b) => [
      b.textContent,
      b.getAttribute('aria-pressed'),
    ]);
    expect(pressed).toEqual([
      ['S', 'false'],
      ['M', 'false'],
      ['L', 'true'],
      ['XL', 'false'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Extra large' }));
    expect(props.onSize).toHaveBeenCalledWith(36);
    fireEvent.click(screen.getByRole('button', { name: 'Align center' }));
    expect(props.onAlign).toHaveBeenCalledWith('center');
    expect(screen.getByRole('button', { name: 'Align left' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('says a mix of fonts, and picks one from its menu', async () => {
    const { props } = bar({ count: 2, texts: ['a', 'b'] });
    const font = screen.getByRole('button', { name: 'Font' });
    expect(font.textContent).toBe('Mixed');
    fireEvent.keyDown(font, { key: 'Enter' });
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual(['Sans', 'Hand', 'Code', 'Bold']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Hand' }));
    expect(props.onFont).toHaveBeenCalledWith(5);
  });

  it('keeps ink and paper in one colour menu, each where it applies', async () => {
    const { props } = bar({ count: 1, papers: ['n'], texts: ['t'] });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Colour' }), { key: 'Enter' });
    const ink = await screen.findByRole('group', { name: 'Ink' });
    const paper = screen.getByRole('group', { name: 'Paper' });
    expect(ink.querySelectorAll('button')).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: 'Pink' }));
    expect(props.onPaper).toHaveBeenCalledWith('#ffdeeb');
    expect(paper.querySelector('[data-paper="rose"]')).not.toBeNull();
  });

  it('groups several elements and ungroups one group, naming the keys', () => {
    const g = bar({ count: 2, texts: ['a', 'b'], groupable: true });
    fireEvent.click(screen.getByRole('button', { name: 'Group' }));
    expect(g.props.onGroup).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Group' }).getAttribute('aria-keyshortcuts')).toBe(
      'Meta+G',
    );
    cleanup();
    const u = bar({ count: 2, inks: ['l'], ungroupable: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }));
    expect(u.props.onUngroup).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Ungroup' }).getAttribute('aria-keyshortcuts')).toBe(
      'Shift+Meta+G',
    );
  });

  it('offers both for one of Excalidraw’s own groups: Group gives it its cell', () => {
    bar({ count: 2, texts: ['a', 'b'], groupable: true, ungroupable: true });
    expect(screen.getByRole('button', { name: 'Group' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ungroup' })).toBeTruthy();
  });

  it('opens a pinned item', () => {
    const { props } = bar({ count: 1, item: 'item-1' }, { itemTitle: 'Tram 28 at dusk' });
    const open = screen.getByRole('button', { name: 'Open “Tram 28 at dusk”' });
    expect(open.hasAttribute('data-board-open')).toBe(true);
    fireEvent.click(open);
    expect(props.onOpen).toHaveBeenCalledWith('item-1');
  });

  it('never takes the focus from the text being typed', () => {
    bar({ count: 1, texts: ['a'] });
    const press = new PointerEvent('pointerdown', { bubbles: true, cancelable: true });
    screen.getByRole('button', { name: 'Large' }).dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('is not there when it has nothing to offer', () => {
    const { container } = bar({ count: 1 });
    expect(container.querySelector('.board-sel')).toBeNull();
  });
});

describe('where the bar stands', () => {
  const room = { width: 800, height: 480 };
  const view = { scrollX: 0, scrollY: 0, zoom: 1 };
  const size = { width: 300, height: 40 };
  const at = (b: { x: number; y: number; width: number; height: number }, v = view) =>
    barBox(barPlace(b, v), size, room, []);

  it('above the selection, centred on it', () => {
    expect(at({ x: 300, y: 200, width: 100, height: 50 })).toEqual({
      left: 200,
      top: 148,
      side: 'above',
    });
  });

  it('below it when there is no room above, at the board’s top when there is none below', () => {
    expect(at({ x: 300, y: 20, width: 100, height: 50 })).toEqual({
      left: 200,
      top: 82,
      side: 'below',
    });
    expect(at({ x: 0, y: 10, width: 100, height: 460 })).toEqual({
      left: 8,
      top: 8,
      side: 'above',
    });
  });

  it('follows the scroll and the zoom, and stays inside the board', () => {
    expect(
      at({ x: 100, y: 300, width: 100, height: 20 }, { scrollX: 50, scrollY: -100, zoom: 2 }),
    ).toEqual({ left: 250, top: 348, side: 'above' });
    expect(at({ x: 2000, y: 300, width: 10, height: 10 }).left).toBe(492);
  });
});

// Round 2 (2026-11-29, the journeys' shot 05g-two-selected-1440: two notes selected near the top
// left of the Organization board, and the bar stood over the board's glass title). The bar never
// covers the board's own chrome: the title at the top left and the dock at the bottom.
describe('the bar keeps clear of the board’s title and dock', () => {
  type B = { left: number; top: number; right: number; bottom: number };
  const meets = (a: B, b: B) =>
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const boxOf = (s: { left: number; top: number }, size: { width: number; height: number }) => ({
    left: s.left,
    top: s.top,
    right: s.left + size.width,
    bottom: s.top + size.height,
  });
  const view = { scrollX: 0, scrollY: 0, zoom: 1 };
  // The board at 1440 (the title "Organization", the dock at the bottom right) and on a phone.
  const wide = {
    room: { width: 1014, height: 640 },
    title: { left: 12, top: 12, right: 150, bottom: 44 },
    dock: { left: 540, top: 580, right: 1002, bottom: 628 },
  };
  const phone = {
    room: { width: 358, height: 480 },
    title: { left: 12, top: 12, right: 170, bottom: 44 },
    dock: { left: 60, top: 420, right: 298, bottom: 468 },
  };

  it('moves along beside the title, still over the selection, when it would cover it', () => {
    // As in the shot: two notes at the top left; the bar centred on them stood on the title.
    const sel = { x: 37, y: 69, width: 232, height: 335 };
    const size = { width: 440, height: 40 };
    // Placed without regard to the title, as it was, it stood on it.
    expect(meets(boxOf(barBox(barPlace(sel, view), size, wide.room, []), size), wide.title)).toBe(
      true,
    );
    const s = barBox(barPlace(sel, view), size, wide.room, [wide.title, wide.dock]);
    const box = boxOf(s, size);
    expect(meets(box, wide.title)).toBe(false);
    expect(s.side).toBe('above');
    expect(box.bottom).toBeLessThanOrEqual(sel.y);
    // Still over the selection, not off to one side.
    expect(box.left).toBeLessThan(sel.x + sel.width);
  });

  it('goes below a narrow selection under the title rather than far from it', () => {
    const sel = { x: 20, y: 70, width: 40, height: 30 };
    const size = { width: 440, height: 40 };
    const s = barBox(barPlace(sel, view), size, wide.room, [wide.title, wide.dock]);
    expect(s.side).toBe('below');
    expect(s.top).toBeGreaterThanOrEqual(sel.y + sel.height);
    expect(meets(boxOf(s, size), wide.title)).toBe(false);
  });

  it('never covers either, wherever the selection is, on a wide board and on a phone', () => {
    let checked = 0;
    for (const board of [wide, phone]) {
      for (const width of [160, 440, board.room.width - 16]) {
        // The bar is never wider than the board less 16 px (board.css .board-sel max-width).
        const size = { width: Math.min(width, board.room.width - 16), height: 40 };
        for (let x = -100; x <= board.room.width; x += 23) {
          for (let y = -100; y <= board.room.height; y += 19) {
            for (const [w, h] of [
              [20, 20],
              [140, 90],
              [400, 300],
              [60, 900],
            ]) {
              const sel = { x, y, width: w, height: h };
              const s = barBox(barPlace(sel, view), size, board.room, [board.title, board.dock]);
              const box = boxOf(s, size);
              const bad =
                meets(box, board.title) ||
                meets(box, board.dock) ||
                box.left < 8 ||
                box.right > board.room.width - 8 ||
                box.top < 8 ||
                box.bottom > board.room.height - 8;
              if (bad) expect({ room: board.room, size, sel, s }).toBe('clear of the chrome');
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });
});

describe('the bar on the board', () => {
  it('stands clear of what the board says to avoid, measured as laid out', () => {
    const frame = document.body.appendChild(document.createElement('div'));
    const title = document.body.appendChild(document.createElement('div'));
    Object.defineProperties(frame, {
      clientWidth: { value: 1014, configurable: true },
      clientHeight: { value: 640, configurable: true },
    });
    Object.defineProperties(title, {
      offsetLeft: { value: 12, configurable: true },
      offsetTop: { value: 12, configurable: true },
      offsetWidth: { value: 138, configurable: true },
      offsetHeight: { value: 32, configurable: true },
      offsetParent: { value: null, configurable: true },
    });
    // jsdom lays nothing out: the bar is as wide as it is at 1440 with text selected.
    const w = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('board-sel') ? 440 : 0;
    });
    const h = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('board-sel') ? 40 : 0;
    });
    try {
      const { container } = render(
        <SelectionBar
          info={{ ...none, count: 2, texts: ['a', 'b'], groupable: true }}
          place={barPlace(
            { x: 37, y: 69, width: 232, height: 335 },
            { scrollX: 0, scrollY: 0, zoom: 1 },
          )}
          container={null}
          avoid={() => [title]}
          onFont={vi.fn()}
          onSize={vi.fn()}
          onAlign={vi.fn()}
          onInk={vi.fn()}
          onPaper={vi.fn()}
          onGroup={vi.fn()}
          onUngroup={vi.fn()}
          onOpen={vi.fn()}
        />,
        { container: frame },
      );
      const el = container.querySelector<HTMLElement>('.board-sel')!;
      const box = {
        left: parseFloat(el.style.left),
        top: parseFloat(el.style.top),
      };
      // Beside the title (12–150 across, 12–44 down), not on it.
      expect(box.left >= 150 || box.top >= 44).toBe(true);
      expect(el.dataset.side).toBe('above');
    } finally {
      w.mockRestore();
      h.mockRestore();
      cleanup();
      frame.remove();
      title.remove();
    }
  });

  it('stands clear of the dock where it is drawn: centred with a translate on a phone', () => {
    // Review of round 2 (2026-11-29, a real drag at 390 px): on a board narrower than 640 px the
    // dock is centred with `left: 50%; translate: -50% 0` (board.css). Its offsetLeft leaves the
    // translate out, so measured as laid out it stood 152 px right of where it is drawn, and the
    // bar of a tall shape at the left stood on its Select tile. Numbers from that run.
    const frame = document.body.appendChild(document.createElement('div'));
    const dock = document.body.appendChild(document.createElement('div'));
    Object.defineProperties(frame, {
      clientWidth: { value: 358, configurable: true },
      clientHeight: { value: 480, configurable: true },
    });
    const drawn = { left: 26.5, top: 424, right: 331.5, bottom: 468 };
    Object.defineProperties(dock, {
      offsetLeft: { value: 179, configurable: true },
      offsetTop: { value: 424, configurable: true },
      offsetWidth: { value: 305, configurable: true },
      offsetHeight: { value: 44, configurable: true },
      offsetParent: { value: null, configurable: true },
    });
    dock.getBoundingClientRect = () =>
      ({ ...drawn, x: drawn.left, y: drawn.top, width: 305, height: 44 }) as DOMRect;
    // A shape's bar (the colour menu only) is narrow.
    const w = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('board-sel') ? 64 : 0;
    });
    const h = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.classList.contains('board-sel') ? 40 : 0;
    });
    try {
      const { container } = render(
        <SelectionBar
          info={{ ...none, count: 1, papers: ['#ffffff'], inks: ['#1e1e1e'] }}
          place={{ left: 16, top: 30, right: 70, bottom: 400 }}
          container={null}
          avoid={() => [dock]}
          onFont={vi.fn()}
          onSize={vi.fn()}
          onAlign={vi.fn()}
          onInk={vi.fn()}
          onPaper={vi.fn()}
          onGroup={vi.fn()}
          onUngroup={vi.fn()}
          onOpen={vi.fn()}
        />,
        { container: frame },
      );
      const el = container.querySelector<HTMLElement>('.board-sel')!;
      const left = parseFloat(el.style.left);
      const top = parseFloat(el.style.top);
      const meets =
        left < drawn.right && drawn.left < left + 64 && top < drawn.bottom && drawn.top < top + 40;
      expect({ left, top, meets }).toMatchObject({ meets: false });
    } finally {
      w.mockRestore();
      h.mockRestore();
      cleanup();
      frame.remove();
      dock.remove();
    }
  });
});
