// @vitest-environment jsdom
// vitest:style_looks (WP-10.27, 07 §4.9, R-42 to R-47): Customize's new rows write one key each:
// Live and its motion on a gradient with a live preset, Texture, a face per kind of item (each
// pick on top of the last, "Library default" clearing it), Captions and Spacing; the sections come
// in the order of 07 §4.9; the labels e2e uses stay; no title= on its controls.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { pageBlockId } from '@/core/page/ids';
import { buildPage } from '@/core/page/model';
import type { PagePatch } from '@/core/page/style';
import { LibraryIndex } from '@/core/scope';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { PageContext, type PageContextValue } from '../context';
import { StylePanel } from '../inspector/StylePanel';

beforeEach(() => {
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const C = '01920000-0000-7000-8000-0000000000c1';

function setup(props: Record<string, unknown> = {}) {
  const page = buildPage({
    collectionId: C,
    blocks: [
      {
        id: pageBlockId(C),
        collection_id: C,
        kind: 'page',
        parent_id: null,
        sort_key: 'a',
        block_props: props,
        deleted_at: null,
      } as Row,
    ],
    places: [],
    members: [],
  });
  const index = new LibraryIndex({
    items: [],
    collections: [{ id: C, name: 'Lisbon trip', parent_id: null, sort_key: 'a', deleted_at: null }],
    item_collections: [],
    item_tags: [],
    reading_content: [],
  });
  const writes: PagePatch[] = [];
  const editor = {
    history: new UndoStack(),
    setStyle: vi.fn((patch: PagePatch) => {
      writes.push(patch);
      return Promise.resolve();
    }),
  };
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
  render(
    <AppContext.Provider value={app}>
      <TipProvider>
        <PageContext.Provider value={ctx}>
          <StylePanel />
        </PageContext.Provider>
      </TipProvider>
    </AppContext.Provider>,
  );
  return { writes };
}

const radio = (name: string | RegExp) => screen.getByRole('radio', { name });
const face = (kind: string, faceName: string) =>
  radio(t('customize.faceChoice', { kind: t(`customize.kind.${kind}`), face: faceName }));

describe('Customize (07 §4.9)', () => {
  it('shows its sections in order', () => {
    setup();
    const headings = [...document.querySelectorAll('[data-style-panel] h3')].map(
      (h) => h.textContent,
    );
    expect(headings).toEqual([
      t('page.style.styles'),
      t('customize.background'),
      t('customize.texture'),
      t('customize.cards'),
      t('customize.captions'),
      t('customize.spacing'),
      t('customize.document'),
    ]);
  });

  it('writes the texture, the caption style and the spacing alone', () => {
    const { writes } = setup();
    fireEvent.click(radio(t('customize.texture.grain')));
    fireEvent.click(radio(t('customize.caption.glass')));
    fireEvent.click(radio(t('customize.spacing.airy')));
    expect(writes).toEqual([{ texture: 'grain' }, { caption_style: 'glass' }, { spacing: 'airy' }]);
  });

  it('puts the caption back to each card’s own', () => {
    const { writes } = setup({ caption_style: 'sticky' });
    expect(radio(t('customize.caption.sticky')).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radio(t('customize.captionDefault')));
    expect(writes).toEqual([{ caption_style: null }]);
  });

  it('writes a face per kind, each pick on top of the last; Library default clears it', () => {
    const { writes } = setup();
    fireEvent.click(face('image', t('customize.face.polaroid')));
    fireEvent.click(face('lot', t('customize.face.ticket')));
    fireEvent.click(face('image', t('customize.libraryDefault')));
    fireEvent.click(face('lot', t('customize.libraryDefault')));
    expect(writes).toEqual([
      { card_faces: { image: 'polaroid' } },
      { card_faces: { image: 'polaroid', lot: 'ticket' } },
      { card_faces: { lot: 'ticket' } },
      { card_faces: null },
    ]);
  });

  it('offers only each kind’s faces, the Home face as Library default', () => {
    setup({ card_faces: { note: 'sticky' } });
    const row = document.querySelector<HTMLElement>('[data-face-kind="image"]')!;
    expect(
      [...row.querySelectorAll('[role="radio"]')].map((r) => r.getAttribute('data-face')),
    ).toEqual(['library', 'plain', 'polaroid', 'slow_polaroid', 'postcard']);
    expect(face('note', t('customize.face.sticky')).getAttribute('aria-checked')).toBe('true');
    expect(within(row).getByText(t('customize.libraryDefault'))).toBeTruthy();
  });

  it('turns a live gradient on and off, and sets its motion', () => {
    const { writes } = setup({ backdrop: { kind: 'gradient', value: 'sunrise', mode: 'faded' } });
    fireEvent.click(screen.getByRole('switch', { name: t('customize.live') }));
    expect(writes).toEqual([
      { backdrop: { kind: 'gradient', value: 'sunrise', mode: 'faded', blur: 0, live: true } },
    ]);
    cleanup();
    const live = setup({ backdrop: { kind: 'gradient', value: 'sunrise', live: true } });
    fireEvent.click(radio(t('customize.motion.slow')));
    fireEvent.click(screen.getByRole('switch', { name: t('customize.live') }));
    expect(live.writes).toEqual([
      {
        backdrop: {
          kind: 'gradient',
          value: 'sunrise',
          mode: 'immersive',
          blur: 0,
          live: true,
          motion: 'slow',
        },
      },
      { backdrop: { kind: 'gradient', value: 'sunrise', mode: 'immersive', blur: 0 } },
    ]);
  });

  it('offers Live only on a gradient with a live preset', () => {
    setup({ backdrop: { kind: 'gradient', value: 'golden_hour' } });
    expect(screen.queryByRole('switch', { name: t('customize.live') })).toBeNull();
    cleanup();
    setup({ backdrop: { kind: 'pattern', value: 'paper' } });
    expect(screen.queryByRole('switch', { name: t('customize.live') })).toBeNull();
    cleanup();
    setup();
    expect(screen.queryByRole('radio', { name: t('customize.motion.calm') })).toBeNull();
  });

  it('keeps the labels the e2e suite clicks: the first “Polaroid” and “Paper” do as before', () => {
    const { writes } = setup();
    const first = (text: string) =>
      [...document.querySelectorAll<HTMLElement>('[data-style-panel] button')].find(
        (e) => e.textContent?.trim() === text || e.getAttribute('aria-label') === text,
      )!;
    fireEvent.click(first('Polaroid'));
    fireEvent.click(first('Paper'));
    expect(writes[0]).toEqual({ card_style: 'polaroid' });
    expect(writes[1]).toMatchObject({ preset: 'paper' });
  });

  it('uses Tip, not title=, on its controls', () => {
    setup({ backdrop: { kind: 'gradient', value: 'sunrise' } });
    fireEvent.click(screen.getByRole('button', { name: /^Backdrop:/ }));
    const titled = [...document.querySelectorAll('button[title], label[title], a[title]')];
    expect(titled).toEqual([]);
  });
});
