// @vitest-environment jsdom
// vitest:style_hero (WP-10.15, review of the Style tab): the name of the page's style is written
// under its miniature, never over the miniature's lines; the preset strip fades only at an edge
// where more presets wait.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { buildPage } from '@/core/page/model';
import { LibraryIndex } from '@/core/scope';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { PageContext, type PageContextValue } from '../context';
import { StylePanel } from './StylePanel';

beforeEach(() => {
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const C = '01920000-0000-7000-8000-0000000000c1';

function setup() {
  const page = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  const index = new LibraryIndex({
    items: [],
    collections: [{ id: C, name: 'Lisbon trip', parent_id: null, sort_key: 'a', deleted_at: null }],
    item_collections: [],
    item_tags: [],
    reading_content: [],
  });
  const editor = { history: new UndoStack(), setStyle: vi.fn(() => Promise.resolve()) };
  const app = {
    library: { index, assets: new Map<string, Row[]>() },
    cache: { url: () => new Promise<string>(() => {}) },
    notify: vi.fn(),
  } as unknown as AppState;
  const ctx = {
    collectionId: C,
    collection: index.collectionById.get(C) ?? null,
    page,
    style: page.style,
    editor: editor as unknown as PageEditor,
    run: <T,>(fn: (ed: PageEditor) => Promise<T>) => fn(editor as unknown as PageEditor),
  } as unknown as PageContextValue;
  return render(
    <AppContext.Provider value={app}>
      <TipProvider>
        <PageContext.Provider value={ctx}>
          <StylePanel />
        </PageContext.Provider>
      </TipProvider>
    </AppContext.Provider>,
  );
}

describe('the Style tab', () => {
  it('writes the style’s name under its miniature, not laid over it', () => {
    setup();
    const hero = screen.getByRole('button', {
      name: t('page.style.openGallery', { name: 'Original' }),
    });
    const name = [...hero.querySelectorAll('span')].find(
      (s) => s.children.length === 0 && s.textContent === 'Original',
    );
    expect(name).toBeTruthy();
    // Not inside the miniature, and not a badge positioned over it.
    expect(name!.closest('.style-preview')).toBeNull();
    expect(name!.closest('.style-hero-badge')).toBeNull();
  });

  it('fades the preset strip only where more presets wait', () => {
    setup();
    // WP-10.27 (audit #40): the strip is an EdgeScroller; its fades are on the scroller.
    const strip = screen.getByRole('group', { name: 'Styles' });
    const edges = strip.closest<HTMLElement>('[data-edge-scroller]')!;
    Object.defineProperty(strip, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(strip, 'clientWidth', { value: 300, configurable: true });
    fireEvent.scroll(strip);
    const fades = () => [
      edges.hasAttribute('data-fade-start'),
      edges.hasAttribute('data-fade-end'),
    ];
    // At the start: solid on the left, a fade on the right.
    expect(fades()).toEqual([false, true]);
    strip.scrollLeft = 600;
    fireEvent.scroll(strip);
    expect(fades()).toEqual([true, false]);
  });
});
