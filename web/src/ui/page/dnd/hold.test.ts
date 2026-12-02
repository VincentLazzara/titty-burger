// @vitest-environment jsdom
// vitest:page_drag_hold (2026-11-29, e2e web_collection_page): a drag holds the page's height, so
// a preview that makes it shorter cannot clamp the scroll and move the page under the pointer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdPageHeight } from './hold';

beforeEach(() => {
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s });
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('holdPageHeight', () => {
  it('keeps the page root at least as tall as when the drag began, then lets go', () => {
    document.body.innerHTML =
      '<div class="page-root" style="min-height: 10px"><article data-page="c1"></article></div>';
    const root = document.querySelector<HTMLElement>('.page-root')!;
    Object.defineProperty(root, 'offsetHeight', { value: 1174 });
    const release = holdPageHeight('c1');
    expect(root.style.minHeight).toBe('1174px');
    release();
    expect(root.style.minHeight).toBe('10px');
  });

  it('does nothing without the page', () => {
    expect(() => holdPageHeight('gone')()).not.toThrow();
  });

  // Round 2 review (2026-11-29): a card dragged out of a short masonry row made the row lay itself
  // out again 200 px shorter; the rows below rose under a resting pointer and the drop target
  // flipped about 7 times a second (e2e:web_short_rows "a drag out of a short masonry row").
  it('keeps each field of the page (a row, "Everything else") as tall as it was, then lets go', () => {
    document.body.innerHTML = `<div class="page-root"><article data-page="c1">
        <div data-block="r1"><div data-field style="min-height: 4px"><div data-container="r1"></div></div></div>
        <section class="page-rest"><div data-field><div data-container="rest"></div></div></section>
      </article></div>`;
    const [row, rest] = document.querySelectorAll<HTMLElement>('[data-field]');
    Object.defineProperty(row, 'offsetHeight', { value: 405 });
    Object.defineProperty(rest, 'offsetHeight', { value: 230 });
    const release = holdPageHeight('c1');
    expect(row.style.minHeight).toBe('405px');
    expect(rest.style.minHeight).toBe('230px');
    release();
    expect(row.style.minHeight).toBe('4px');
    expect(rest.style.minHeight).toBe('');
  });
});
