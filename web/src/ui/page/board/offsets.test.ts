// @vitest-environment jsdom
// vitest:board_offsets, the board's canvas offset kept right for Excalidraw (integration check,
// 2026-11-29: on the user's Organization board, after the page scrolled, a click on a note hit
// the canvas 54 px off). Excalidraw listens for scrolls only on the container it found when it
// mounted, so a scroll of any scroller holding the board must ask it to read the offset again;
// scrolls elsewhere (the sidebar, a list in a menu) do not. Round 2 (2026-11-29): content above
// the board that grows or shrinks with no scroll (a line typed into a text above it, a picture
// loading) moves the board too, and nothing scrolls; so a press or a wheel on the board reads the
// offset again first, at once, before Excalidraw takes it. It is read again only when it moved:
// a read Excalidraw did not need re-renders the whole board.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepOffsets } from './offsets';

let frames: FrameRequestCallback[] = [];
const flush = () => {
  const now = frames;
  frames = [];
  for (const f of now) f(0);
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => undefined;
  });
  document.body.innerHTML =
    '<div id="main"><div id="page"><div id="board"><div class="excalidraw"><canvas id="canvas"></canvas></div></div></div></div><nav id="side"></nav>';
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const el = (id: string) => document.getElementById(id)!;
const scroll = (target: EventTarget) => target.dispatchEvent(new Event('scroll'));

/** Excalidraw as the board sees it: the offset it holds, and where its canvas really is now. */
function board(start = { offsetLeft: 300, offsetTop: 260 }) {
  let held = start;
  const at = { left: start.offsetLeft, top: start.offsetTop };
  const canvas = el('board').querySelector<HTMLElement>('.excalidraw')!;
  canvas.getBoundingClientRect = () =>
    ({ left: at.left, top: at.top, x: at.left, y: at.top, width: 800, height: 480 }) as DOMRect;
  const api = {
    refresh: vi.fn(() => {
      held = { offsetLeft: at.left, offsetTop: at.top };
    }),
    getAppState: () => held,
  };
  /** The board moves on screen (the page scrolled, or what is above it grew). */
  const move = (dy: number, dx = 0) => {
    at.top += dy;
    at.left += dx;
  };
  return { api, move, held: () => held };
}

describe('keepOffsets', () => {
  it('reads the offset again after the main pane holding the board scrolls, once a frame', () => {
    const { api, move } = board();
    const stop = keepOffsets(el('board'), api);
    move(-54);
    scroll(el('main'));
    scroll(el('main'));
    scroll(el('page'));
    expect(api.refresh).not.toHaveBeenCalled();
    flush();
    expect(api.refresh).toHaveBeenCalledTimes(1);
    move(-20);
    scroll(document);
    flush();
    expect(api.refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('leaves scrolls of what does not hold the board alone', () => {
    const { api, move } = board();
    const stop = keepOffsets(el('board'), api);
    move(-54);
    scroll(el('side'));
    flush();
    expect(api.refresh).not.toHaveBeenCalled();
    stop();
  });

  it('stops listening, and drops a pending read, when cleaned up', () => {
    const { api, move } = board();
    const stop = keepOffsets(el('board'), api);
    move(-54);
    scroll(el('main'));
    stop();
    flush();
    scroll(el('main'));
    flush();
    el('canvas').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(api.refresh).not.toHaveBeenCalled();
  });

  it('reads it again before a press when the board moved with no scroll, before Excalidraw', () => {
    const { api, move, held } = board();
    const stop = keepOffsets(el('board'), api);
    // A line typed above the board pushed it 28 px down; nothing scrolled.
    move(28);
    let seen: unknown = null;
    el('canvas').addEventListener('pointerdown', () => (seen = held()));
    el('canvas').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(api.refresh).toHaveBeenCalledTimes(1);
    // Excalidraw's own handler, on the canvas, already has the new offset.
    expect(seen).toEqual({ offsetLeft: 300, offsetTop: 288 });
    stop();
  });

  it('reads it again before a wheel (a zoom is centred on the pointer)', () => {
    const { api, move } = board();
    const stop = keepOffsets(el('board'), api);
    move(-40, 12);
    el('canvas').dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true }));
    expect(api.refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('reads it again when the pointer comes onto the board, so hovering is right too', () => {
    const { api, move } = board();
    const stop = keepOffsets(el('board'), api);
    move(30);
    el('board').dispatchEvent(new PointerEvent('pointerenter'));
    expect(api.refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('reads it again on a move when the board moved under a resting pointer, before its hover', () => {
    // Review of round 2 (2026-11-29): the pointer was already on the board when what is above it
    // grew, so no pointer came onto it; Excalidraw's hover (the move cursor, a resize handle's
    // cursor) used the old offset until the next press.
    const { api, move, held } = board();
    const stop = keepOffsets(el('board'), api);
    move(36);
    let seen: unknown = null;
    el('canvas').addEventListener('pointermove', () => (seen = held()));
    el('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(seen).toEqual({ offsetLeft: 300, offsetTop: 296 });
    // The next moves find it where it is.
    el('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    expect(api.refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('never asks Excalidraw to read an offset that has not moved', () => {
    const { api } = board();
    const stop = keepOffsets(el('board'), api);
    el('canvas').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    el('board').dispatchEvent(new PointerEvent('pointerenter'));
    el('canvas').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    el('canvas').dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    scroll(el('main'));
    flush();
    expect(api.refresh).not.toHaveBeenCalled();
    stop();
  });
});
