// @vitest-environment jsdom
// vitest:page_items (WP-10.15): the cards a long container draws follow it when it moves on the
// page. A row above that gets shorter moves "Everything else" up without a scroll or a resize of
// its own; the container measures again when anything between it and the scroll area resizes.
import { cleanup, render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFieldViewport } from './viewport';

type Callback = () => void;
const observers: { cb: Callback; els: Set<Element> }[] = [];

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      entry: { cb: Callback; els: Set<Element> };
      constructor(cb: Callback) {
        this.entry = { cb, els: new Set() };
        observers.push(this.entry);
      }
      observe(el: Element) {
        this.entry.els.add(el);
      }
      unobserve(el: Element) {
        this.entry.els.delete(el);
      }
      disconnect() {
        this.entry.els.clear();
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let contentTop = 2000;
const rect = (top: number) => ({
  top,
  left: 0,
  right: 900,
  bottom: top + 10,
  width: 900,
  height: 10,
});

function Probe({ out }: { out: { top: number } }) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const v = useFieldViewport(scroller, content);
  out.top = v.top;
  return (
    <div ref={scroller} data-testid="scroller">
      <div data-testid="doc">
        <div data-testid="above" />
        <div data-testid="wrap">
          <div ref={content} data-testid="content" />
        </div>
      </div>
    </div>
  );
}

describe('useFieldViewport', () => {
  it('measures again when the container moves because something above it changed', async () => {
    const proto = HTMLElement.prototype;
    const saved = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: HTMLElement) {
      return (this.dataset.testid === 'content' ? rect(contentTop) : rect(0)) as DOMRect;
    };
    try {
      contentTop = 2000;
      const out = { top: 0 };
      const { getByTestId } = render(<Probe out={out} />);
      await waitFor(() => expect(out.top).toBe(-2000));
      // The row above shrinks by 1800 px: the doc gets shorter, the container moves up.
      contentTop = 200;
      const doc = getByTestId('doc');
      const watching = observers.filter((o) => o.els.has(doc));
      expect(watching.length).toBeGreaterThan(0);
      for (const o of watching) o.cb();
      await waitFor(() => expect(out.top).toBe(-200));
    } finally {
      proto.getBoundingClientRect = saved;
    }
  });
});
