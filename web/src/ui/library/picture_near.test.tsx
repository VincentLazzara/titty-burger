// @vitest-environment jsdom
// vitest:picture_near (integration check 2026-11-29, e2e:web_cover_upload): a picture in the
// library's main scroller starts to load within 1200 px of the scroller, not of the window. With
// the window as the root, the scroller's clip came first and the margin never applied: a page's
// cover band mounted just above the scrolled pane never loaded until it was scrolled back on
// screen. Outside the scroller (an overlay), the window is the root, as before.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { AssetImage } from './media';

let observed: { root: Element | Document | null | undefined; rootMargin?: string }[] = [];

beforeEach(() => {
  observed = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(_cb: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
        observed.push({ root: options.root, rootMargin: options.rootMargin });
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pic = {
  id: 'p1',
  item_id: 'i1',
  role: 'original',
  sha256: 'ab'.padEnd(64, '0'),
  bucket: 'assets',
  storage_path: 'u/p1',
  mime: 'image/jpeg',
  state: 'uploaded',
  deleted_at: null,
} as unknown as Row;

const app = {
  cache: { known: () => null, url: vi.fn(() => new Promise<string>(() => {})), prefetch: vi.fn() },
  library: { assets: new Map<string, Row[]>(), products: new Map() },
} as unknown as AppState;

describe('when a picture starts to load', () => {
  it('counts the margin from the main scroller when the picture is in it', () => {
    const { container } = render(
      <AppContext.Provider value={app}>
        <div className="main-scroll">
          <div className="main-pane">
            <AssetImage asset={pic} alt="" />
          </div>
        </div>
      </AppContext.Provider>,
    );
    expect(observed).toEqual([
      { root: container.querySelector('.main-scroll'), rootMargin: '1200px' },
    ]);
  });

  it('counts it from the window outside the main scroller', () => {
    render(
      <AppContext.Provider value={app}>
        <div role="dialog">
          <AssetImage asset={pic} alt="" />
        </div>
      </AppContext.Provider>,
    );
    expect(observed).toHaveLength(1);
    expect(observed[0].root ?? null).toBeNull();
    expect(observed[0].rootMargin).toBe('1200px');
  });
});
