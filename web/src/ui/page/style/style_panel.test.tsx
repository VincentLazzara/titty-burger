// @vitest-environment jsdom
// vitest:page_style_panel (WP-10.15, ADR-0013 §3): the inspector's Style tab writes the page block
// through editor.setStyle with only the keys a change makes: a preset from the strip or the
// gallery, "From this collection" (an image backdrop with readable colors from its dominant
// color), backdrop kinds, document and text color (with the contrast warning and its fix), font,
// separator, wide page, card style, and Reset to Original.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { pageBlockId } from '@/core/page/ids';
import { buildPage } from '@/core/page/model';
import {
  contrastRatio,
  imageBackdropPatch,
  presetPatch,
  textColorFor,
  type PagePatch,
} from '@/core/page/style';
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
const TRAM = '01920000-0000-7000-8000-0000000000a3';

const item = (id: string, title: string, dominant: string | null): Row =>
  ({
    id,
    type: 'image',
    title,
    dominant_color: dominant,
    created_at: '2026-10-01T00:00:00Z',
    deleted_at: null,
    purged_at: null,
  }) as Row;

const ITEMS = [
  item('01920000-0000-7000-8000-0000000000a1', 'Brass lamp', '#c49a3a'),
  item('01920000-0000-7000-8000-0000000000a2', 'Azulejo tiles', '#1f4f9a'),
  item(TRAM, 'Tram 28', '#e2b23c'),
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

const CHILD = '01920000-0000-7000-8000-0000000000c2';

function setup(props: Record<string, unknown> = {}, opts: { children?: boolean } = {}) {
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
    collections: [
      { id: C, name: 'Lisbon trip', parent_id: null, sort_key: 'a', deleted_at: null },
      ...(opts.children
        ? [{ id: CHILD, name: 'Alfama', parent_id: C, sort_key: 'b', deleted_at: null }]
        : []),
    ],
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
    library: {
      index,
      assets: new Map(ITEMS.map((i) => [i.id, [asset(i.id)]])),
    },
    cache: { url: () => new Promise<string>(() => {}) },
    notify: vi.fn(),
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
  return { writes, editor };
}

const button = (name: string | RegExp, root: HTMLElement = document.body) =>
  within(root).getByRole('button', { name });

describe('Customize › Subcollections (WP-10.62)', () => {
  it('shows only on a page with subcollections', () => {
    setup();
    expect(document.querySelector('[data-children-section]')).toBeNull();
    cleanup();
    setup({}, { children: true });
    expect(document.querySelector('[data-children-section]')).not.toBeNull();
    expect(screen.getByRole('switch', { name: t('page.children.show') })).toBeTruthy();
    expect(screen.getByRole('switch', { name: t('page.readDown') })).toBeTruthy();
    // Cards by default; the folder choices show with Folders only.
    const look = screen.getByRole('radiogroup', { name: t('page.children.look') });
    expect(
      within(look)
        .getByRole('radio', { name: t('page.children.look.cards') })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.queryByRole('radiogroup', { name: t('page.children.colors') })).toBeNull();
  });

  it('writes the look, the colors and the hover, one key each; defaults clear the key', () => {
    const { writes } = setup({}, { children: true });
    fireEvent.click(screen.getByRole('radio', { name: t('page.children.look.folders') }));
    expect(writes).toEqual([{ children_look: 'folders' }]);
    cleanup();
    const next = setup(
      { children_look: 'folders', children_palette: 'earth', children_hover: 'tilt' },
      { children: true },
    );
    const colors = screen.getByRole('radiogroup', { name: t('page.children.colors') });
    expect(
      within(colors)
        .getByRole('radio', { name: t('page.children.palette.earth') })
        .getAttribute('aria-checked'),
    ).toBe('true');
    // Each scheme shows three of its fills.
    expect(colors.querySelectorAll('.children-palette-art i')).toHaveLength(12);
    fireEvent.click(within(colors).getByRole('radio', { name: t('page.children.palette.mono') }));
    fireEvent.click(within(colors).getByRole('radio', { name: t('page.children.palette.auto') }));
    fireEvent.click(screen.getByRole('radio', { name: t('page.children.hover.lift') }));
    fireEvent.click(screen.getByRole('radio', { name: t('page.children.look.cards') }));
    expect(next.writes).toEqual([
      { children_palette: 'mono' },
      { children_palette: null },
      { children_hover: null },
      { children_look: null },
    ]);
  });

  it('turns the strip and read-down off and on', () => {
    const { writes } = setup({ children_strip: false }, { children: true });
    // With the strip off there is no look to pick.
    expect(screen.queryByRole('radiogroup', { name: t('page.children.look') })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: t('page.children.show') }));
    fireEvent.click(screen.getByRole('switch', { name: t('page.readDown') }));
    expect(writes).toEqual([{ children_strip: null }, { read_down: 'off' }]);
  });
});

describe('the Style panel', () => {
  it('applies a preset from the strip as one setStyle write', () => {
    const { writes } = setup();
    fireEvent.click(button(t('pagePreset.paper')));
    expect(writes).toEqual([presetPatch('paper')]);
  });

  it('marks the preset the page shows', () => {
    setup({ preset: 'ink' });
    expect(button(t('pagePreset.ink')).getAttribute('aria-pressed')).toBe('true');
    expect(button(t('pagePreset.paper')).getAttribute('aria-pressed')).toBe('false');
  });

  it('writes the font, separator, wide page and card style keys alone', () => {
    const { writes } = setup();
    fireEvent.click(screen.getByRole('radio', { name: /Serif/ }));
    fireEvent.click(screen.getByRole('radio', { name: t('page.separator.wave') }));
    fireEvent.click(screen.getByRole('switch', { name: t('page.style.wide') }));
    fireEvent.click(screen.getByRole('radio', { name: t('page.style.cards.polaroid') }));
    expect(writes).toEqual([
      { font: 'serif' },
      { separator: 'wave' },
      { wide: true },
      { card_style: 'polaroid' },
    ]);
  });

  it('puts the card style back to the library one', () => {
    const { writes } = setup({ card_style: 'flat' });
    fireEvent.click(screen.getByRole('radio', { name: t('page.style.cards.library') }));
    expect(writes).toEqual([{ card_style: null }]);
  });

  it('picks a document color; Automatic writes nothing when already so', () => {
    const { writes } = setup();
    fireEvent.click(button(/^Document color:/));
    fireEvent.click(button(t('page.style.swatch', { color: '#11141b' })));
    fireEvent.click(button(t('page.style.auto')));
    expect(writes).toEqual([{ doc_color: '#11141b' }]);
  });

  it('warns about text that does not read, and fixes it with the suggestion', () => {
    const { writes } = setup({ doc_color: '#ffffff', text_color: '#c8c8c8' });
    const warning = screen.getByRole('status');
    expect(warning.textContent).toContain(
      t('page.style.lowContrast', { ratio: contrastRatio('#c8c8c8', '#ffffff').toFixed(1) }),
    );
    fireEvent.click(button(t('page.style.useSuggested'), warning));
    expect(writes).toEqual([{ text_color: textColorFor('#ffffff') }]);
    expect(contrastRatio(writes[0].text_color!, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('warns about an accent that does not read on the page, and fixes it', () => {
    const { writes } = setup({ doc_color: '#ffffff', text_color: '#11141b', accent: '#ffe066' });
    const warning = screen.getByRole('status');
    expect(warning.textContent).toContain(
      t('page.style.lowContrast', { ratio: contrastRatio('#ffe066', '#ffffff').toFixed(1) }),
    );
    fireEvent.click(button(t('page.style.useSuggested'), warning));
    expect(writes).toHaveLength(1);
    expect(contrastRatio(writes[0].accent!, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('shows no warning when the text reads', () => {
    setup({ preset: 'paper' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  // The harness does not rebuild the page after a write, as a slow sync would not: each change
  // still builds on the one before it.
  it('picks a pattern backdrop, then blurs it, each change on top of the last', () => {
    const { writes } = setup({ backdrop: { kind: 'pattern', value: 'dots' } });
    fireEvent.click(button(/^Backdrop:/));
    fireEvent.click(screen.getByRole('radio', { name: t('page.style.kind.pattern') }));
    fireEvent.click(button(t('page.backdrop.grid')));
    fireEvent.click(screen.getByRole('switch', { name: t('page.style.blur') }));
    expect(writes).toEqual([
      { backdrop: { kind: 'pattern', value: 'grid', mode: 'immersive', blur: 0 } },
      { backdrop: { kind: 'pattern', value: 'grid', mode: 'immersive', blur: 18 } },
    ]);
  });

  it('keeps Faded when Blur follows quickly', () => {
    const { writes } = setup({ backdrop: { kind: 'pattern', value: 'dots' } });
    fireEvent.click(button(/^Backdrop:/));
    fireEvent.click(screen.getByRole('radio', { name: t('page.style.faded') }));
    fireEvent.click(screen.getByRole('switch', { name: t('page.style.blur') }));
    expect(writes.at(-1)).toEqual({
      backdrop: { kind: 'pattern', value: 'dots', mode: 'faded', blur: 18 },
    });
  });

  it('a gradient color that settles after a new direction keeps the direction', () => {
    const { writes } = setup();
    fireEvent.click(button(/^Backdrop:/));
    fireEvent.click(screen.getByRole('radio', { name: t('page.style.kind.gradient') }));
    vi.useFakeTimers();
    try {
      const from = screen.getByLabelText(t('page.style.gradientFrom'), {
        selector: 'input[type=color]',
      });
      fireEvent.change(from, { target: { value: '#ff0000' } });
      fireEvent.click(button(t('page.style.angle', { angle: 90 })));
      act(() => void vi.advanceTimersByTime(300));
    } finally {
      vi.useRealTimers();
    }
    expect(writes.map((w) => w.backdrop?.value)).toEqual([
      'linear:90:#ffd6a5:#b9a4ff',
      'linear:90:#ff0000:#b9a4ff',
    ]);
  });

  it('picks a saved picture as the backdrop', () => {
    const { writes } = setup();
    fireEvent.click(button(/^Backdrop:/));
    fireEvent.click(screen.getByRole('radio', { name: t('page.style.kind.image') }));
    fireEvent.click(button('Tram 28'));
    expect(writes).toEqual([
      { backdrop: { kind: 'image', value: TRAM, mode: 'immersive', blur: 0 } },
    ]);
  });

  it('resets to Original, and is off when the page is original', () => {
    const { writes } = setup({ preset: 'paper', wide: true });
    fireEvent.click(button(t('page.style.reset')));
    expect(writes).toEqual([{ ...presetPatch('original'), wide: null }]);
    cleanup();
    setup();
    expect((button(t('page.style.reset')) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the style gallery', () => {
  const open = () => {
    fireEvent.click(button(new RegExp(`^${t('page.style.openGallery', { name: '' })}`)));
    return screen.getByRole('dialog');
  };

  it('applies a preset and closes', () => {
    const { writes } = setup();
    const dialog = open();
    fireEvent.click(button(t('pagePreset.dusk'), dialog));
    // Dusk's gradient has a live preset: the gallery showed it moving, so it is picked live.
    expect(writes).toEqual([presetPatch('dusk', true)]);
    expect(writes[0].backdrop).toMatchObject({ kind: 'gradient', value: 'dusk', live: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('searches the presets', () => {
    setup();
    const dialog = open();
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'dus' } });
    const names = within(dialog)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'))
      .filter((n) => n && !n.startsWith('Style from'));
    expect(names).toContain(t('pagePreset.dusk'));
    expect(names).not.toContain(t('pagePreset.paper'));
  });

  it('dresses the page in a picture of the collection, with colors that read', () => {
    const { writes } = setup();
    const dialog = open();
    fireEvent.click(within(dialog).getByRole('radio', { name: t('page.style.faded') }));
    fireEvent.click(button(t('page.style.imageStyle', { name: 'Tram 28' }), dialog));
    expect(writes).toEqual([imageBackdropPatch(TRAM, '#e2b23c', 'faded')]);
    const patch = writes[0];
    expect(patch.backdrop).toMatchObject({ kind: 'image', value: TRAM, mode: 'faded' });
    expect(contrastRatio(patch.text_color!, patch.doc_color!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(patch.accent!, patch.doc_color!)).toBeGreaterThanOrEqual(4.5);
  });
});
