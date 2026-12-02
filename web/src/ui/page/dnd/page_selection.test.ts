// @vitest-environment jsdom
// vitest:page_selection (WP-10.24, R-24): on a collection page's rows ⌘/Ctrl-click toggles an item
// and Shift-click selects a range, as in the library grid. A press with one of those keys selects:
// it never starts a drag of the page's cards, even when the pointer moves a little on the way.
import { describe, expect, it } from 'vitest';
import { pointerStartsDrag } from './PageDnd';

const press = (over: Partial<PointerEvent> = {}, target: Element = document.createElement('div')) =>
  ({
    isPrimary: true,
    button: 0,
    pointerType: 'mouse',
    target,
    ...over,
  }) as unknown as PointerEvent;

describe('a press on a page card', () => {
  it('starts a drag when plain', () => {
    expect(pointerStartsDrag(press())).toBe(true);
  });

  it.each(['metaKey', 'ctrlKey', 'shiftKey'] as const)('selects, not drags, with %s', (key) => {
    expect(pointerStartsDrag(press({ [key]: true }))).toBe(false);
  });

  it('leaves touch, other buttons and controls alone', () => {
    expect(pointerStartsDrag(press({ pointerType: 'touch' }))).toBe(false);
    expect(pointerStartsDrag(press({ button: 2 }))).toBe(false);
    const field = document.createElement('input');
    expect(pointerStartsDrag(press({}, field))).toBe(false);
  });
});
