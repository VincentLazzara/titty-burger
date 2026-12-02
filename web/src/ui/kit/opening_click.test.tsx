// @vitest-environment jsdom
// vitest:opening_click (round 2 review, 2026-11-29): a card opens its overlay on its first click,
// so the second click of a double-click landed on what the overlay drew under the pointer. In a
// note it selected the word there, and the next key replaced it, saved. A surface that opens under
// the pointer eats the rest of the click run that opened it: the presses whose count says they
// began before it (2 and up), until the pointer goes down anew.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEatOpeningClicks } from './opening_click';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Opened() {
  useEatOpeningClicks();
  return <p data-t="">milk</p>;
}

/** A press on `el` as the browser sends it, with its click count; true when nothing ate it. */
function press(el: Element, type: string, detail: number) {
  const heard = vi.fn();
  el.addEventListener(type, heard);
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, detail });
  el.dispatchEvent(ev);
  el.removeEventListener(type, heard);
  return { prevented: ev.defaultPrevented, heard: heard.mock.calls.length > 0 };
}

describe('the rest of the click that opened a surface', () => {
  it('reaches nothing in it: the second press, its click and the double click', () => {
    const { container } = render(<Opened />);
    const line = container.querySelector('[data-t]')!;
    for (const type of ['mousedown', 'mouseup', 'click']) {
      expect(press(line, type, 2)).toEqual({ prevented: true, heard: false });
    }
    expect(press(line, 'dblclick', 2)).toEqual({ prevented: true, heard: false });
    // A triple click's third press began before it too.
    expect(press(line, 'mousedown', 3)).toEqual({ prevented: true, heard: false });
  });

  it('stops at the next press of its own, and after a second', () => {
    const { container, unmount } = render(<Opened />);
    const line = container.querySelector('[data-t]')!;
    expect(press(line, 'mousedown', 1)).toEqual({ prevented: false, heard: true });
    // Its own double click now selects as ever.
    expect(press(line, 'mousedown', 2)).toEqual({ prevented: false, heard: true });
    expect(press(line, 'dblclick', 2)).toEqual({ prevented: false, heard: true });
    unmount();

    vi.useFakeTimers();
    const again = render(<Opened />);
    vi.advanceTimersByTime(1000);
    const p = again.container.querySelector('[data-t]')!;
    expect(press(p, 'mousedown', 2)).toEqual({ prevented: false, heard: true });
  });

  it('leaves a click made with the keyboard alone (its count is 0)', () => {
    const { container } = render(<Opened />);
    expect(press(container.querySelector('[data-t]')!, 'click', 0)).toEqual({
      prevented: false,
      heard: true,
    });
  });
});
