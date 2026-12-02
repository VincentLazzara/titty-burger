// @vitest-environment jsdom
// vitest:row_settle (2026-11-29, the user: "Make it have a delay to not be annoying so if we
// vertically go past a lot at once they all dont animate just the last one"): the sidebar's rows
// play their hover motion only where the pointer or the keyboard settles. One timer for the whole
// list restarts on every row; when it fires (--hover-intent, 140 ms) the row under the pointer
// gets data-play, and loses it when its animation ends. A fast sweep plays only the last row; the
// selected row does not replay on hover; a touch, a coarse pointer or reduced motion plays
// nothing; leaving the list cancels; a click plays at once, as press feedback.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOVER_INTENT_MS, useRowSettle } from './useRowSettle';

let fine = true;
let reduce = false;
beforeEach(() => {
  vi.useFakeTimers();
  fine = true;
  reduce = false;
  vi.stubGlobal(
    'matchMedia',
    vi.fn((q: string) => ({
      matches: q.includes('reduced-motion') ? reduce : q.includes('pointer: fine') ? fine : false,
      addEventListener() {},
      removeEventListener() {},
    })),
  );
  window.matchMedia = globalThis.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Nav({ current }: { current?: number }) {
  const ref = useRef<HTMLElement>(null);
  useRowSettle(ref, '[data-place] > .sb-row');
  return (
    <nav ref={ref}>
      <h3 data-testid="head">Collections</h3>
      <ul>
        {Array.from({ length: 8 }, (_, i) => (
          <li key={i} data-place="collection">
            <button type="button" className="sb-tree-chevron" data-testid={`chevron${i}`} />
            <a
              href={`#/c/${i}`}
              className="sb-row"
              data-testid={`row${i}`}
              aria-current={current === i ? 'page' : undefined}
            >
              <span className="sb-mark" data-testid={`mark${i}`} />
              <span className="sb-label">Room {i}</span>
            </a>
          </li>
        ))}
        <li>
          <a href="#/trash" className="sb-row" data-testid="other">
            Trash
          </a>
        </li>
      </ul>
    </nav>
  );
}

const over = (el: Element, pointerType = 'mouse') =>
  fireEvent.pointerOver(el, { pointerType, bubbles: true });
const playing = (root: HTMLElement) =>
  [...root.querySelectorAll('[data-play]')].map((e) => e.getAttribute('data-testid'));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
/** jsdom has no AnimationEvent: an event with its name. */
const animationEnd = (el: Element, animationName: string) =>
  el.dispatchEvent(Object.assign(new Event('animationend', { bubbles: true }), { animationName }));

describe('the sidebar’s hover intent', () => {
  it('waits 140 ms on a row before it plays', () => {
    expect(HOVER_INTENT_MS).toBe(140);
    const { container, getByTestId } = render(<Nav />);
    over(getByTestId('row2'));
    wait(HOVER_INTENT_MS - 1);
    expect(playing(container)).toEqual([]);
    wait(1);
    expect(playing(container)).toEqual(['row2']);
  });

  it('plays only the last row of a fast sweep down the list', () => {
    const { container, getByTestId } = render(<Nav />);
    // A flick: about 30 ms a row, through the label and the mark of each.
    for (let i = 0; i < 8; i++) {
      over(getByTestId(`mark${i}`));
      wait(15);
      over(getByTestId(`row${i}`).querySelector('.sb-label')!);
      wait(15);
      expect(playing(container)).toEqual([]);
    }
    wait(HOVER_INTENT_MS);
    expect(playing(container)).toEqual(['row7']);
    // Never two at once.
    expect(container.querySelectorAll('[data-play]')).toHaveLength(1);
  });

  it('plays once per visit: moving inside the row does not restart it', () => {
    const { container, getByTestId } = render(<Nav />);
    const row = getByTestId('row1');
    over(row);
    wait(100);
    over(row.querySelector('.sb-label')!);
    wait(40);
    expect(playing(container)).toEqual(['row1']);
    animationEnd(row.querySelector('.sb-mark')!, 'glyph-settle');
    expect(playing(container)).toEqual([]);
    over(row.querySelector('.sb-mark')!);
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
  });

  it('ends the play when its animation ends, and never leaves it on', () => {
    const { container, getByTestId } = render(<Nav />);
    over(getByTestId('row3'));
    wait(HOVER_INTENT_MS);
    // Another element's animation (the sidebar's flyout) does not end it.
    animationEnd(getByTestId('row3'), 'sb-fly-in');
    expect(playing(container)).toEqual(['row3']);
    // Without an animationend (a row with no motion), it clears itself.
    wait(2000);
    expect(playing(container)).toEqual([]);
  });

  it('cancels when the pointer leaves the list or crosses a heading', () => {
    const { container, getByTestId } = render(<Nav />);
    over(getByTestId('row4'));
    wait(80);
    fireEvent.pointerLeave(container.querySelector('nav')!, { pointerType: 'mouse' });
    wait(HOVER_INTENT_MS);
    expect(playing(container)).toEqual([]);
    over(getByTestId('row5'));
    wait(80);
    over(getByTestId('head'));
    wait(HOVER_INTENT_MS);
    expect(playing(container)).toEqual([]);
  });

  it('does not replay the selected row on hover', () => {
    const { container, getByTestId } = render(<Nav current={2} />);
    over(getByTestId('row2'));
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
  });

  it('plays only rows the sidebar gives motion', () => {
    const { container, getByTestId } = render(<Nav />);
    over(getByTestId('other'));
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
  });

  it('plays nothing for touch, a coarse pointer or reduced motion', () => {
    const { container, getByTestId } = render(<Nav />);
    over(getByTestId('row1'), 'touch');
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
    fine = false;
    over(getByTestId('row2'));
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
    fine = true;
    reduce = true;
    over(getByTestId('row3'));
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
    fireEvent.click(getByTestId('row4'));
    expect(playing(container)).toEqual([]);
  });

  it('settles on the row the keyboard stops on, not each row it passes', () => {
    const { container, getByTestId } = render(<Nav />);
    // jsdom never matches :focus-visible; here every focus is the keyboard's.
    const own = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) {
      return own.call(this, s === ':focus-visible' ? ':focus' : s);
    });
    // Holding the arrow key or Tab: a row every 40 ms.
    for (let i = 0; i < 6; i++) {
      act(() => getByTestId(`row${i}`).focus());
      wait(40);
    }
    expect(playing(container)).toEqual([]);
    wait(HOVER_INTENT_MS);
    expect(playing(container)).toEqual(['row5']);
    // Focus leaving the list cancels a row still waiting.
    act(() => getByTestId('row1').focus());
    act(() =>
      getByTestId('head').closest('nav')!.querySelector<HTMLElement>('a[href="#/trash"]')!.focus(),
    );
    wait(HOVER_INTENT_MS);
    expect(playing(container)).toEqual(['row5']);
  });

  it('ignores a focus the pointer or a closing popover leaves', () => {
    const { container, getByTestId } = render(<Nav />);
    act(() => getByTestId('row2').focus());
    wait(HOVER_INTENT_MS * 2);
    expect(playing(container)).toEqual([]);
  });

  it('plays a clicked row at once, but not for a click on the chevron beside it', () => {
    const { container, getByTestId } = render(<Nav />);
    fireEvent.click(getByTestId('chevron6'));
    expect(playing(container)).toEqual([]);
    fireEvent.click(getByTestId('row6'));
    expect(playing(container)).toEqual(['row6']);
  });

  it('stops listening when the sidebar goes', () => {
    const { container, getByTestId, unmount } = render(<Nav />);
    const row = getByTestId('row1');
    over(row);
    unmount();
    wait(HOVER_INTENT_MS * 2);
    expect(row.hasAttribute('data-play')).toBe(false);
    expect(container.innerHTML).toBe('');
  });
});
