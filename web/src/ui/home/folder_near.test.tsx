// @vitest-environment jsdom
// vitest:folder_near (round 2, 2026-11-29): on a touch screen a folder's strip of pictures starts
// to load 900 px before the folder reaches the library's main scroller, not the window. With the
// window as the root, the scroller's clip comes first and the margin never applies, so a folder
// just below the pane's edge waited until it was on screen (as media.tsx did; picture_near).
// Outside the scroller (All collections in a dialog, a test), the window is the root.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { treeLibrary, type TreeSpec } from '@/test/tree';
import { fakeApp, looksOf, Shell } from './test_shell';
import { FolderStack, type FolderEntry } from './FolderStack';

vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => new Map() }));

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
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // A touch screen: the folders show strips, so they watch for the screen.
  vi.stubGlobal(
    'matchMedia',
    vi.fn((q: string) => ({
      matches: q === '(hover: none)',
      addEventListener() {},
      removeEventListener() {},
    })),
  );
  window.matchMedia = globalThis.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SPEC: TreeSpec = {
  collections: [
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
  ],
  items: [['tiles', ['Bathroom'], { dominant_color: '#1f4f9a' }]],
};

const asset = (itemId: string): Row =>
  ({
    id: `as-${itemId}`,
    item_id: itemId,
    role: 'original',
    mime: 'image/jpeg',
    state: 'uploaded',
    deleted_at: null,
    sha256: `sha-${itemId}`,
    bucket: 'originals',
    storage_path: `u/${itemId}.jpg`,
  }) as Row;

function draw(inScroller: boolean) {
  const lib = treeLibrary(SPEC);
  const pictures = lib.rows.items.filter((i) => i.type === 'image');
  const base = fakeApp(lib.index);
  const app = {
    ...base,
    library: { ...base.library, assets: new Map(pictures.map((i) => [i.id, [asset(i.id)]])) },
    cache: { url: () => new Promise<string>(() => {}) },
  } as unknown as typeof base;
  const bath = lib.index.collectionById.get(lib.refs.id('Bathroom'))!;
  const entries: FolderEntry[] = [{ collection: bath, items: pictures }];
  const stack = (
    <FolderStack entries={entries} dark={false} accent="#ec5b2a" label="Subcollections" />
  );
  return render(
    <Shell app={app} looks={looksOf(lib.index)}>
      {inScroller ? (
        <div className="main-scroll">
          <div className="main-pane">{stack}</div>
        </div>
      ) : (
        stack
      )}
    </Shell>,
  );
}

describe('when a folder’s strip starts to load', () => {
  it('counts the margin from the main scroller when the folder is in it', () => {
    const { container } = draw(true);
    expect(observed).toEqual([
      { root: container.querySelector('.main-scroll'), rootMargin: '900px 0px' },
    ]);
  });

  it('counts it from the window outside the main scroller', () => {
    draw(false);
    expect(observed).toHaveLength(1);
    expect(observed[0].root ?? null).toBeNull();
    expect(observed[0].rootMargin).toBe('900px 0px');
  });
});
