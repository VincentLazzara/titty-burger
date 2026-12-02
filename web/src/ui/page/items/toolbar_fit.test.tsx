// @vitest-environment jsdom
// vitest:page_items, the row header's toolbar fit (WP-10.15): one observer watches the header and
// the boxes of its title line. A render that changes nothing on that line forces no layout, and a
// box that leaves the line is no longer watched, so a detached node is not held.
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useToolbarFit } from './toolbar_fit';

let observed: Set<Element>;
let unobserved: Element[];

beforeEach(() => {
  observed = new Set();
  unobserved = [];
  class Observer {
    observe(el: Element) {
      observed.add(el);
    }
    unobserve(el: Element) {
      observed.delete(el);
      unobserved.push(el);
    }
    disconnect() {
      observed.clear();
    }
  }
  vi.stubGlobal('ResizeObserver', Observer);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function Header({ subtitle, tick }: { subtitle: boolean; tick: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useToolbarFit(ref);
  return (
    <div ref={ref} className="page-row-header" data-tick={tick}>
      <div className="page-row-title-line">
        <span className="title">Title</span>
        {subtitle && <button className="subtitle">Add a subtitle</button>}
      </div>
      <div className="page-row-tools-full" />
      <div className="page-row-tools-compact" />
    </div>
  );
}

describe('useToolbarFit', () => {
  it('measures again only when the title line changes, and lets go of boxes that left it', () => {
    const style = vi.spyOn(window, 'getComputedStyle');
    const { container, rerender } = render(<Header subtitle tick={0} />);
    const link = container.querySelector('.subtitle')!;
    expect(observed.has(link)).toBe(true);
    const first = style.mock.calls.length;
    rerender(<Header subtitle tick={1} />);
    rerender(<Header subtitle tick={2} />);
    // Nothing on the title line changed: no layout is forced.
    expect(style.mock.calls.length).toBe(first);
    rerender(<Header subtitle={false} tick={3} />);
    expect(unobserved).toContain(link);
    expect(observed.has(link)).toBe(false);
    expect(style.mock.calls.length).toBeGreaterThan(first);
  });

  it('says when a narrow header’s folded toolbar goes under the title (phase-10 QA 2)', () => {
    // A narrow header folds by its own rule (styles.css): the full toolbar is never drawn. The
    // header still says when the folded one went to a line of its own, so that line can take the
    // clearance the title line keeps for the block's handle and menu (styles.css).
    const box = (el: Element) => (el as HTMLElement).className;
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).includes('page-row-tools-compact') ? 120 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return box(this).includes('page-row-header') ? 363 : 0;
    });
    let titleWidth = 250;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const right = box(this) === 'title' ? titleWidth : 0;
      return { left: 0, right, top: 0, bottom: 20, width: right, height: 20 } as DOMRect;
    });
    function Narrow({ title }: { title: string }) {
      const ref = useRef<HTMLDivElement>(null);
      useToolbarFit(ref);
      return (
        <div
          ref={ref}
          className="page-row-header"
          style={{ paddingLeft: '10px', paddingRight: '66px', columnGap: '14px' }}
        >
          <div className="page-row-title-line">
            <span className="title">{title}</span>
          </div>
          <div className="page-row-tools-full" />
          <div className="page-row-tools-compact" />
        </div>
      );
    }
    // 363 px less 76 of padding: 250 + 14 + 120 does not fit beside the title.
    const { container, rerender } = render(<Narrow title="A long title" />);
    const header = container.querySelector<HTMLElement>('.page-row-header')!;
    expect(header.hasAttribute('data-wrapped')).toBe(true);
    // The CSS folds it: the header does not, or a wider header later would stay folded.
    expect(header.hasAttribute('data-fold')).toBe(false);
    // A short title leaves it room beside it.
    titleWidth = 100;
    rerender(<Narrow title="Short" />);
    expect(header.hasAttribute('data-wrapped')).toBe(false);
  });
});
