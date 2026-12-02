// @vitest-environment jsdom
// vitest:page_fx_panels (WP-10.65, ADR-0021 §4): the Customize panel's header and background
// pickers with effects, over a mocked effects worker. The cover pop-over's Effect tab shows the
// mockup's six tiles and "Save header" bakes the picked effect from the header picture and saves
// it through attachPageMedia, keeping the old header; the background's Image tab shows the
// picture with its six tiles, the fade, the readability line (warning under 4.5:1) and "Save
// background", which writes a faded media backdrop; Photo writes the item itself, faded. An item's
// version menu offers "Use as page header" only over a collection page.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EffectSpec } from '@/core/effects/types';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { pageBlockId } from '@/core/page/ids';
import { buildPage } from '@/core/page/model';
import { LibraryIndex } from '@/core/scope';
import { t } from '@/messages/t';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { VersionStrip } from '@/ui/library/VersionStrip';
import { versionsOf } from '@/ui/library/versions';
import { PageContext, type PageContextValue } from '../context';
import { HeaderTargetContext, headerSourceOf, type HeaderTarget } from '../headerTarget';
import { StylePanel } from '../inspector/StylePanel';

const fx = vi.hoisted(() => ({
  /** The mean grey of the renders: dark enough that an unfaded background fails the check. */
  grey: 60,
  previews: [] as { spec: EffectSpec; maxSide: number }[],
  bakes: [] as EffectSpec[],
}));

vi.mock('@/workers/effects_client', () => ({
  renderEffectPreview: vi.fn(async (_source: Blob, spec: EffectSpec, maxSide: number) => {
    fx.previews.push({ spec, maxSide });
    const g = fx.grey;
    return { width: 2, height: 1, data: new Uint8ClampedArray([g, g, g, 255, g, g, g, 255]) };
  }),
  bakeEffect: vi.fn(async (_source: Blob, spec: EffectSpec) => {
    fx.bakes.push(spec);
    return {
      blob: new Blob(['baked'], { type: 'image/webp' }),
      mime: 'image/webp',
      width: 2048,
      height: 1152,
      sha256: 'ab'.repeat(32),
    };
  }),
}));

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
  // jsdom draws nothing: a canvas that hands back what was put in, and object URLs.
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        putImageData: () => {},
        drawImage: () => {},
        getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
      }) as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb) {
    cb(new Blob(['preview']));
  });
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => ({ width: 2, height: 1, close: () => {} })),
  );
  let n = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:preview-${(n += 1)}` }));
  URL.revokeObjectURL = () => {};
  fx.previews.length = 0;
  fx.bakes.length = 0;
  fx.grey = 60;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const C = '01920000-0000-7000-8000-0000000000c1';
const LAMP = '01920000-0000-7000-8000-0000000000a1';

const ITEMS = [
  {
    id: LAMP,
    type: 'image',
    title: 'Brass lamp',
    dominant_color: '#c49a3a',
    created_at: '2026-10-01T00:00:00Z',
    deleted_at: null,
    purged_at: null,
  } as Row,
];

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

function setup(props: Record<string, unknown>) {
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
    members: ITEMS,
  });
  const index = new LibraryIndex({
    items: ITEMS,
    collections: [{ id: C, name: 'Lamps', parent_id: null, sort_key: 'a', deleted_at: null }],
    item_collections: [],
    item_tags: [],
    reading_content: [],
  });
  const editor = {
    history: new UndoStack(),
    setStyle: vi.fn(() => Promise.resolve()),
    attachPageMedia: vi.fn(() => Promise.resolve()),
  };
  const sync = { sync: vi.fn(() => Promise.resolve()) };
  const app = {
    library: { index, assets: new Map(ITEMS.map((i) => [i.id, [asset(i.id)]])) },
    cache: {
      url: () => new Promise<string>(() => {}),
      blob: vi.fn(() => Promise.resolve(new Blob(['photo'], { type: 'image/jpeg' }))),
    },
    notify: vi.fn(),
    sync,
    prefs: { accent: null },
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
  return { editor, app };
}

const tiles = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-fx-tile]')].map((b) => b.dataset.fxTile);

describe('the header’s Effect tab', () => {
  it('shows the six tiles and saves the picked effect as a new header, keeping the old', async () => {
    const { editor } = setup({ cover: LAMP, doc_color: '#efe9dc', text_color: '#24304a' });
    fireEvent.click(screen.getByRole('button', { name: /^Cover image:/ }));
    fireEvent.click(screen.getByRole('radio', { name: t('page.fx.tab.effect') }));
    expect(tiles()).toEqual(['none', 'halftone', 'riso', 'noisy_halftone', 'dither', 'overprint']);
    expect(screen.getByText(t('page.fx.headerHint'))).toBeTruthy();
    const save = () =>
      document.querySelector<HTMLButtonElement>('[data-save-header]') as HTMLButtonElement;
    // Plain on a header that was not styled has nothing to save.
    expect(save().disabled).toBe(true);
    fireEvent.click(document.querySelector('[data-fx-tile="halftone"]')!);
    await waitFor(() => expect(save().disabled).toBe(false));
    // The tiles and the band preview come from the worker; the preview at REF_SIDE.
    await waitFor(() => expect(fx.previews.some((p) => p.maxSide === 1000)).toBe(true));
    fireEvent.click(save());
    await waitFor(() => expect(editor.attachPageMedia).toHaveBeenCalledTimes(1));
    expect(fx.bakes).toHaveLength(1);
    expect(fx.bakes[0]).toMatchObject({
      effect: 'halftone',
      params: { cell: 7, inks: ['#24304a'], paper: '#efe9dc' },
    });
    const [id, file, patch, options] = editor.attachPageMedia.mock.calls[0] as unknown as [
      string,
      { mime: string; width: number; sha256: string },
      Record<string, unknown>,
      { keepCover: boolean },
    ];
    expect(file).toMatchObject({ mime: 'image/webp', width: 2048, sha256: 'ab'.repeat(32) });
    expect(patch).toEqual({
      cover_media: id,
      cover_fx: { source: { kind: 'item', id: LAMP }, spec: fx.bakes[0] },
    });
    expect(options).toEqual({ keepCover: true });
  });

  it('switches between page colours and riso inks', async () => {
    setup({ cover: LAMP, doc_color: '#efe9dc', text_color: '#24304a' });
    fireEvent.click(screen.getByRole('button', { name: /^Cover image:/ }));
    fireEvent.click(screen.getByRole('radio', { name: t('page.fx.tab.effect') }));
    fireEvent.click(document.querySelector('[data-fx-tile="riso"]')!);
    fireEvent.click(screen.getByRole('radio', { name: t('page.fx.inks.riso') }));
    await waitFor(() =>
      expect(
        fx.previews.some(
          (p) =>
            p.maxSide === 1000 && p.spec.effect === 'riso' && p.spec.params.paper === '#f4efe4',
        ),
      ).toBe(true),
    );
    expect(screen.getByText(t('page.fx.grainSize'))).toBeTruthy();
  });
});

describe('the background picture with an effect', () => {
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: /^Backdrop:/ }));
  };

  it('shows the picture, the tiles and a readability line that warns under 4.5:1', async () => {
    setup({
      backdrop: { kind: 'image', value: LAMP, mode: 'immersive', blur: 0 },
      doc_color: '#efe9dc',
      text_color: '#24304a',
    });
    open();
    expect(screen.getByText(t('page.fx.from', { name: 'Brass lamp' }))).toBeTruthy();
    expect(tiles()).toEqual(['none', 'dither', 'halftone', 'noisy_halftone', 'ascii', 'bitmap']);
    fireEvent.click(document.querySelector('[data-fx-tile="dither"]')!);
    const line = () => document.querySelector<HTMLElement>('.fx-read')!;
    await waitFor(() => expect(line().dataset.readability).toBeDefined());
    // A dark picture at the default fade (62%) reads; unfaded it would not.
    expect(line().dataset.readability).toBe('ok');
    const fade = screen.getByRole('slider', { name: t('page.fx.fade') });
    fireEvent.keyDown(fade, { key: 'Home' });
    await waitFor(() => expect(line().dataset.readability).toBe('low'));
    expect(line().textContent).toMatch(/fade more/i);
  });

  it('Save background bakes the effect and writes a faded media backdrop', async () => {
    const { editor } = setup({
      backdrop: { kind: 'image', value: LAMP, mode: 'immersive', blur: 0 },
      doc_color: '#efe9dc',
      text_color: '#24304a',
    });
    open();
    fireEvent.click(document.querySelector('[data-fx-tile="dither"]')!);
    const save = () => document.querySelector<HTMLButtonElement>('[data-save-background]')!;
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(editor.attachPageMedia).toHaveBeenCalledTimes(1));
    expect(fx.bakes[0]).toMatchObject({ effect: 'dither', params: { method: 'bayer8', scale: 4 } });
    const [id, , patch] = editor.attachPageMedia.mock.calls[0] as unknown as [
      string,
      unknown,
      { backdrop: Record<string, unknown> },
    ];
    expect(patch.backdrop).toEqual({
      kind: 'media',
      value: id,
      mode: 'faded',
      blur: 0,
      fade: 62,
      fx: { source: { kind: 'item', id: LAMP }, spec: fx.bakes[0] },
    });
  });

  it('Photo writes the item itself, faded', async () => {
    const { editor } = setup({
      backdrop: { kind: 'image', value: LAMP, mode: 'immersive', blur: 0 },
    });
    open();
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-save-background]')!);
    await waitFor(() => expect(editor.setStyle).toHaveBeenCalled());
    expect(editor.setStyle).toHaveBeenCalledWith({
      backdrop: { kind: 'image', value: LAMP, mode: 'faded', blur: 0, fade: 62 },
    });
    expect(fx.bakes).toEqual([]);
  });
});

describe('“Use as page header” in the version menu', () => {
  const pic = asset(LAMP);
  const strip = (target: HeaderTarget | null) => {
    const app = {
      account: { write: vi.fn(), delete: vi.fn() },
      cache: { url: () => new Promise<string>(() => {}) },
      notify: vi.fn(),
      sync: { sync: vi.fn(() => Promise.resolve()) },
      library: { assets: new Map() },
    } as unknown as AppState;
    const versions = versionsOf(ITEMS[0], [
      { ...pic, mime: 'image/jpeg', width: 900, height: 600 },
    ]);
    render(
      <AppContext.Provider value={app}>
        <TipProvider>
          <HeaderTargetContext.Provider value={target}>
            <VersionStrip
              item={ITEMS[0]}
              details={undefined}
              versions={versions}
              viewing={versions[0].id}
              shownId={null}
              onView={() => {}}
            />
          </HeaderTargetContext.Provider>
        </TipProvider>
      </AppContext.Provider>,
    );
  };
  const openMenu = async () => {
    fireEvent.pointerDown(screen.getByRole('button', { name: t('versions.more') }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    await act(() => Promise.resolve());
    return document.querySelector<HTMLElement>('[data-version-menu]')!;
  };

  it('makes the version the header of the page the panel is over', async () => {
    const use = vi.fn(() => Promise.resolve());
    strip({ name: 'Lamps', use });
    const menu = await openMenu();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: t('versions.useAsHeader') }));
    });
    expect(use).toHaveBeenCalledWith(ITEMS[0], expect.objectContaining({ id: pic.id }));
  });

  it('restyles later from an effect version’s own source, so effects never stack', () => {
    const effect = { ...pic, id: 'as-effect', role: 'effect', source_asset_id: pic.id };
    expect(headerSourceOf(ITEMS[0], effect)).toEqual({
      kind: 'asset',
      id: pic.id,
      item_id: ITEMS[0].id,
    });
    expect(headerSourceOf(ITEMS[0], { ...effect, source_asset_id: null })).toEqual({
      kind: 'asset',
      id: 'as-effect',
      item_id: ITEMS[0].id,
    });
    expect(headerSourceOf(ITEMS[0], pic)).toEqual({
      kind: 'asset',
      id: pic.id,
      item_id: ITEMS[0].id,
    });
  });

  it('is not offered away from a collection page', async () => {
    strip(null);
    const menu = await openMenu();
    expect(within(menu).queryByRole('menuitem', { name: t('versions.useAsHeader') })).toBeNull();
  });
});
