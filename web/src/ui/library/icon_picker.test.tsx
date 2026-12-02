// @vitest-environment jsdom
// vitest:icon_picker (2026-11-21, mockup D): the picker is titled "Icon for <name>" and has the
// Icons, Emoji, Letters and Upload tabs; Icons suggests from the name first, then the whole set,
// searchable; each pick (a glyph, an emoji, letters, an upload, a swatch, a Wada pair, Shuffle,
// Remove) is written at once as block_props `icon`, keeping the colours when the shape changes;
// an uploaded SVG is sanitized (no scripts, handlers, foreignObject or outside references), kept
// within 24 KiB, and marked mono when it has one colour; a sidebar row's tile opens the picker
// without following the link, and Escape gives the focus back to the row.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ICON_SRC, suggestedGlyphs, type CollectionIcon } from '@/core/page/identity_props';
import { iconPairs, loadWada } from '@/data/wada';
import { contrastRatio } from '@/core/page/style';
import { hasMessage, t } from '@/messages/t';
import { treeLibrary } from '@/test/tree';
import { fakeApp, looksOf, Shell } from '@/ui/home/test_shell';
import { parseRoute } from '@/ui/route';
import { EMOJI } from './emoji';
import { isOneColour, sanitizeSvg, svgIcon, IconUploadError } from './icon_upload';
import { tileInk, tintOver } from '@/ui/look/CollectionIcon';
import { STATIC_GLYPHS } from '@/ui/look/glyphs';
import { glyphLabel, ICON_SWATCHES, IconPickerPanel, searchGlyphs } from './IconPicker';
import { Sidebar } from './Sidebar';

const writes = vi.hoisted(() => ({ list: [] as [string, { icon?: unknown }][] }));

vi.mock('@/ui/look/useWriteCollectionProps', () => ({
  useWriteCollectionProps: () => async (id: string, patch: { icon?: unknown }) => {
    writes.list.push([id, patch]);
    return true;
  },
}));
// The whole Lucide set is a lazy chunk; here a few names past the static ones stand for it.
vi.mock('@/ui/look/glyphs', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/ui/look/glyphs')>();
  return {
    ...real,
    glyphNames: async () => [...Object.keys(real.STATIC_GLYPHS), 'anchor', 'zebra-crossing'],
    useGlyph: (name: string | null | undefined) => (name && real.STATIC_GLYPHS[name]) || null,
  };
});
vi.mock('@/ui/auctions/useEndingSoon', () => ({
  useEndingSoon: () => ({ count: 0, level: 'calm' }),
}));
vi.mock('@/ui/library/SyncStatus', () => ({ SyncStatus: () => null }));
vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
vi.mock('@/ui/library/drag/useCollectionDropTarget', () => ({
  useCollectionDropTarget: () => ({ props: { style: {} }, over: false, label: null }),
}));
vi.mock('@/ui/library/organize/SidebarMenus', () => ({
  CollectionMenu: () => null,
  TagMenu: () => null,
  NewCollectionButton: () => null,
}));

const NAME = '3D Printing Ideas';
const spec = {
  collections: [
    [NAME, null],
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
  ] as [string, string | null][],
  items: [],
};

beforeEach(() => {
  writes.list = [];
  localStorage.clear();
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderPanel(name = NAME) {
  const lib = treeLibrary(spec);
  const id = lib.refs.id(name);
  render(
    <Shell app={fakeApp(lib.index)} looks={looksOf(lib.index)}>
      <IconPickerPanel collectionId={id} name={name} />
    </Shell>,
  );
  return { lib, id };
}

const last = () => writes.list.at(-1)?.[1].icon as CollectionIcon | null | undefined;
const tab = (name: string) => screen.getByRole('tab', { name });

describe('the icon picker', () => {
  it('is titled for the collection, with four tabs that the arrows move between', () => {
    renderPanel();
    expect(screen.getByRole('heading').textContent).toBe(`Icon for ${NAME}`);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Icons',
      'Emoji',
      'Letters',
      'Upload',
    ]);
    expect(tab('Icons').getAttribute('aria-selected')).toBe('true');
    tab('Icons').focus();
    fireEvent.keyDown(tab('Icons'), { key: 'ArrowRight' });
    expect(tab('Emoji').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('Emoji'));
    fireEvent.keyDown(tab('Emoji'), { key: 'ArrowLeft' });
    fireEvent.keyDown(tab('Icons'), { key: 'ArrowLeft' });
    expect(tab('Upload').getAttribute('aria-selected')).toBe('true');
  });

  it('suggests glyphs from the name, then the whole set, and searches it', async () => {
    renderPanel();
    const suggested = document.querySelector('[data-suggested]')!;
    const glyphs = (el: Element) =>
      [...el.querySelectorAll('[data-glyph]')].map((b) => b.getAttribute('data-glyph'));
    expect(glyphs(suggested)).toEqual(suggestedGlyphs(NAME));
    expect(glyphs(suggested).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(glyphs(document.querySelector('[data-all-glyphs]')!)).toContain('zebra-crossing'),
    );
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search icons' }), {
      target: { value: 'bath' },
    });
    expect(document.querySelector('[data-suggested]')).toBeNull();
    expect(glyphs(document.querySelector('[data-all-glyphs]')!)).toContain('bath');
    expect(searchGlyphs(['house', 'bath'], 'apartment')).toEqual(['house']);
    expect(searchGlyphs(['book-open', 'box'], 'book open')).toEqual(['book-open']);
  });

  it('writes a picked glyph at once, and keeps the colours when the shape changes', () => {
    const { id } = renderPanel();
    fireEvent.click(screen.getAllByRole('button', { name: 'bath' })[0]);
    expect(writes.list).toEqual([[id, { icon: { kind: 'glyph', name: 'bath' } }]]);
    expect(screen.getAllByRole('button', { name: 'bath' })[0].getAttribute('aria-pressed')).toBe(
      'true',
    );
    const [, teal] = ICON_SWATCHES.find(([n]) => n === 'teal')!;
    fireEvent.click(screen.getByRole('radio', { name: 'Teal' }));
    expect(last()).toEqual({ kind: 'glyph', name: 'bath', fg: teal });
    expect(screen.getByRole('radio', { name: 'Teal' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getAllByRole('button', { name: 'house' })[0]);
    expect(last()).toEqual({ kind: 'glyph', name: 'house', fg: teal });
    // The preview follows.
    const preview = document.querySelector<HTMLElement>('[data-icon-preview]')!;
    expect(preview.style.getPropertyValue('--ci-fg')).toBe(teal);
    // Theme color takes the colour off again.
    fireEvent.click(screen.getByRole('radio', { name: 'Theme color' }));
    expect(last()).toEqual({ kind: 'glyph', name: 'house' });
  });

  it('colours the default icon when only a colour is picked', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('radio', { name: 'Rose' }));
    expect(last()).toMatchObject({ kind: 'glyph', name: suggestedGlyphs(NAME)[0] });
  });

  it('Theme color on the default icon writes nothing, so it keeps following the name', () => {
    renderPanel();
    const auto = screen.getByRole('radio', { name: 'Theme color' });
    expect(auto.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(auto);
    expect(writes.list).toEqual([]);
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveProperty('disabled', true);
  });

  it('names each glyph through the catalog: its own label, else its name in words', () => {
    const unnamed = Object.keys(STATIC_GLYPHS).filter((g) => !hasMessage(`iconPicker.glyph.${g}`));
    expect(unnamed).toEqual([]);
    expect(glyphLabel('disc-3')).toBe('record');
    expect(glyphLabel('zebra-crossing')).toBe('zebra crossing');
  });

  it('every swatch reads at 3:1 on the bare surfaces, and its glyph on its own tint', () => {
    const light = ['#ffffff', '#f0f1f3', '#fffefb', '#f6f5f1'];
    const dark = ['#1d1f22', '#141517', '#30353d', '#262a31', '#1c1714', '#120f0d'];
    for (const [, hex] of ICON_SWATCHES) {
      expect(contrastRatio(hex, '#ffffff')).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(hex, '#1d1f22')).toBeGreaterThanOrEqual(3);
      for (const ground of [...light, ...dark]) {
        const ink = tileInk(hex, null, ground);
        expect(contrastRatio(ink, tintOver(hex, ground))).toBeGreaterThanOrEqual(3);
        // A bare glyph (a child row) reads on the ground itself.
        expect(contrastRatio(tileInk(hex, null, ground, 'glyph'), ground)).toBeGreaterThanOrEqual(
          3,
        );
      }
    }
    // Gold falls short on its tint over the sidebar's light ground, so it is drawn darker there;
    // a tile with a fill of its own keeps the fg as picked.
    const [, gold] = ICON_SWATCHES.find(([n]) => n === 'gold')!;
    expect(contrastRatio(gold, tintOver(gold, '#f0f1f3'))).toBeLessThan(3);
    expect(tileInk(gold, null, '#f0f1f3')).not.toBe(gold);
    expect(tileInk(gold, '#fff4d6', '#f0f1f3')).toBe(gold);
  });

  it('offers Wada pairs that set the tile and the glyph, with More', async () => {
    renderPanel();
    const data = await loadWada();
    const pairs = iconPairs(data, 'light');
    const strip = await waitFor(() => {
      const el = document.querySelector('[data-combos]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(strip.querySelectorAll('button')).toHaveLength(10);
    fireEvent.click(strip.querySelector('button')!);
    expect(last()).toMatchObject({ fg: pairs[0].fg, bg: pairs[0].bg });
    expect(strip.querySelector('button')!.getAttribute('aria-pressed')).toBe('true');
    // Its name is the book's colours.
    expect(strip.querySelector('button')!.getAttribute('aria-label')).toMatch(/ with /);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(strip.querySelectorAll('button')).toHaveLength(40);
    fireEvent.click(screen.getByRole('button', { name: 'Fewer' }));
    expect(strip.querySelectorAll('button')).toHaveLength(10);
  });

  it('picks an emoji from the grid, by search, or typed', () => {
    renderPanel();
    fireEvent.click(tab('Emoji'));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search emoji' }), {
      target: { value: 'sail' },
    });
    const grid = document.querySelector('[data-emoji-grid]')!;
    expect(within(grid as HTMLElement).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'sailboat' }));
    expect(last()).toEqual({ kind: 'emoji', value: '⛵' });
    const own = screen.getByRole('textbox', { name: 'Type or paste any emoji' });
    fireEvent.change(own, { target: { value: '🦊' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    expect(last()).toEqual({ kind: 'emoji', value: '🦊' });
  });

  it('names every emoji in the catalog', () => {
    expect(EMOJI.length).toBeGreaterThanOrEqual(150);
    expect(EMOJI.filter(([, slug]) => !hasMessage(`iconPicker.emoji.${slug}`))).toEqual([]);
    expect(new Set(EMOJI.map(([e]) => e)).size).toBe(EMOJI.length);
  });

  it('writes up to three letters after a pause, and never more', () => {
    vi.useFakeTimers();
    renderPanel();
    fireEvent.click(tab('Letters'));
    const input = screen.getByRole('textbox', { name: 'Letters or numbers, up to 3' });
    expect((input as HTMLInputElement).value).toBe('3P');
    fireEvent.change(input, { target: { value: 'ABCD' } });
    act(() => vi.advanceTimersByTime(400));
    expect(writes.list).toEqual([]);
    fireEvent.change(input, { target: { value: '3DP' } });
    expect(writes.list).toEqual([]);
    act(() => vi.advanceTimersByTime(400));
    expect(last()).toEqual({ kind: 'letters', value: '3DP' });
    const preview = document.querySelector('.ip-letters .ci-text')!;
    expect(preview.getAttribute('data-text')).toBe('3DP');
  });

  it('stores an uploaded one-colour SVG as a mono data: URI', async () => {
    renderPanel();
    fireEvent.click(tab('Upload'));
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h20v20H2z" fill="#222"/></svg>';
    const file = new File([svg], 'cube.svg', { type: 'image/svg+xml' });
    const input = document.querySelector<HTMLInputElement>('[data-icon-file]')!;
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });
    await waitFor(() => expect(last()).toBeTruthy());
    const icon = last() as Extract<CollectionIcon, { kind: 'image' }>;
    expect(icon.kind).toBe('image');
    expect(icon.mono).toBe(true);
    expect(icon.src.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(atob(icon.src.split(',')[1])).toContain('<path');
  });

  it('takes a pasted SVG while the Upload tab has the focus, not only the Choose button', async () => {
    renderPanel();
    fireEvent.click(tab('Upload'));
    tab('Upload').focus();
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>';
    await act(async () => {
      fireEvent.paste(tab('Upload'), {
        clipboardData: { files: [], getData: (type: string) => (type === 'text/plain' ? svg : '') },
      });
    });
    await waitFor(() => expect(last()).toBeTruthy());
    const icon = last() as Extract<CollectionIcon, { kind: 'image' }>;
    expect(icon.kind).toBe('image');
    expect(atob(icon.src.split(',')[1])).toContain('<path');
    // Clicking the empty drop zone focuses it, so a paste after that lands too.
    expect(document.querySelector<HTMLElement>('[data-icon-drop]')!.tabIndex).toBe(-1);
  });

  it('says why a file was refused', async () => {
    renderPanel();
    fireEvent.click(tab('Upload'));
    const input = document.querySelector<HTMLInputElement>('[data-icon-file]')!;
    await act(async () => {
      fireEvent.change(input, {
        target: { files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })] },
      });
    });
    expect((await screen.findByRole('alert')).textContent).toBe(t('iconPicker.uploadUnreadable'));
    expect(writes.list).toEqual([]);
  });

  it('shuffles to a suggested glyph and a pair, and Remove clears the icon', async () => {
    renderPanel();
    expect(screen.getByRole('button', { name: 'Remove' })).toHaveProperty('disabled', true);
    await waitFor(() => expect(document.querySelector('[data-combos]')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }));
    const icon = last() as Extract<CollectionIcon, { kind: 'glyph' }>;
    expect(suggestedGlyphs(NAME)).toContain(icon.name);
    expect(icon.fg).toMatch(/^#[0-9a-f]{6}$/);
    expect(icon.bg).toMatch(/^#[0-9a-f]{6}$/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(last()).toBeNull();
  });
});

describe('an uploaded SVG', () => {
  it('loses scripts, handlers, foreignObject, style sheets and outside references', () => {
    const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload="alert(1)">
      <script>alert(2)</script>
      <style>@import url(https://evil.test/x.css);</style>
      <foreignObject><div>hi</div></foreignObject>
      <image href="https://evil.test/p.png" width="10" height="10"/>
      <use xlink:href="https://evil.test/s.svg#a"/>
      <use href="#local"/>
      <rect id="local" width="10" height="10" fill="url(https://evil.test/#g)" onclick="x()"/>
      <circle cx="5" cy="5" r="2" style="fill: url(#ok)"/>
    </svg>`;
    const clean = sanitizeSvg(dirty)!;
    for (const bad of [
      'script',
      'alert',
      'onload',
      'onclick',
      'foreignObject',
      'evil.test',
      '@import',
      '<image',
      '<style',
    ])
      expect(clean).not.toContain(bad);
    // DOMPurify's SVG profile drops <use> altogether; drawn shapes and local paint stay.
    expect(clean).not.toContain('<use');
    expect(clean).toContain('id="local"');
    expect(clean).toContain('url(#ok)');
    expect(clean.startsWith('<svg')).toBe(true);
  });

  it('is not an SVG when it is not one', () => {
    expect(sanitizeSvg('<html><body>hi</body></html>')).toBeNull();
    expect(() => svgIcon('just text')).toThrow(IconUploadError);
  });

  it('is one colour with one fill (or none set), not with two or a gradient', () => {
    const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
    expect(isOneColour(svg('<path d="M0 0h1"/>'))).toBe(true);
    expect(
      isOneColour(svg('<path fill="#000" d="M0 0h1"/><path style="fill:#000" d="M1 1h1"/>')),
    ).toBe(true);
    expect(isOneColour(svg('<path fill="none" stroke="currentColor" d="M0 0h1"/>'))).toBe(true);
    expect(isOneColour(svg('<path fill="#000"/><path fill="#f00"/>'))).toBe(false);
    // An unset fill paints black, so it is a colour of its own beside a red one.
    expect(isOneColour(svg('<path d="M0 0h1"/><path fill="#e11d48" d="M1 1h1"/>'))).toBe(false);
    expect(isOneColour(svg('<path d="M0 0h1"/><path fill="black" d="M1 1h1"/>'))).toBe(true);
    // Paint is inherited from a group; currentColor is the inherited color.
    expect(isOneColour(svg('<g fill="#e11d48"><path d="M0 0h1"/><path d="M1 1h1"/></g>'))).toBe(
      true,
    );
    expect(
      isOneColour(svg('<g color="#e11d48"><path fill="currentColor"/></g><path fill="#000"/>')),
    ).toBe(false);
    // A clip path's shapes are not painted.
    expect(
      isOneColour(svg('<clipPath id="c"><rect fill="#fff"/></clipPath><path fill="#0a0"/>')),
    ).toBe(true);
    expect(isOneColour(svg('<path style="fill:#000; stroke:#0f0"/>'))).toBe(false);
    expect(
      isOneColour(
        svg('<linearGradient id="g"><stop offset="0"/></linearGradient><path fill="url(#g)"/>'),
      ),
    ).toBe(false);
  });

  it('is refused past 24 KiB as a data: URI', () => {
    const big = `<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M0 0h1v1z"/>'.repeat(1200)}</svg>`;
    expect(() => svgIcon(big)).toThrow(/too_big/);
    const ok = svgIcon('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1"/></svg>');
    expect(ok.src.length).toBeLessThanOrEqual(MAX_ICON_SRC);
  });
});

describe('the sidebar opens it', () => {
  it('from a row’s tile, without following the link; Escape gives the row its focus back', async () => {
    const lib = treeLibrary(spec);
    location.hash = '#/';
    render(
      <Shell app={fakeApp(lib.index)} looks={looksOf(lib.index)}>
        <Sidebar route={parseRoute('#/')} />
      </Shell>,
    );
    const link = [
      ...document.querySelectorAll<HTMLAnchorElement>('[data-place="collection"] a'),
    ].find((a) => a.querySelector('.truncate')?.textContent === 'Apartment')!;
    const mark = link.querySelector<HTMLElement>('.sb-mark')!;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => {
      mark.dispatchEvent(click);
    });
    expect(click.defaultPrevented).toBe(true);
    const dialog = await screen.findByRole('dialog', { name: 'Icon for Apartment' });
    expect(dialog.closest('nav')).toBeNull();
    // Keys in the picker do not reach the row (ArrowLeft would fold it).
    const search = within(dialog).getByRole('searchbox', { name: 'Search icons' });
    fireEvent.keyDown(search, { key: 'ArrowLeft' });
    expect(link.getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      fireEvent.keyDown(dialog, { key: 'Escape' });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(link);
    expect(location.hash).toBe('#/');
  });
});

describe('the collection menu', () => {
  it('has "Icon and color…", which opens the picker once the menu has closed', async () => {
    const { CollectionMenu } =
      await vi.importActual<typeof import('./organize/SidebarMenus')>('./organize/SidebarMenus');
    const { UiContext } = await import('./ui-state');
    const lib = treeLibrary(spec);
    const onEditIcon = vi.fn();
    render(
      <Shell app={fakeApp(lib.index)} looks={looksOf(lib.index)}>
        <UiContext.Provider value={{ confirm: vi.fn() } as never}>
          <CollectionMenu
            collection={lib.index.collectionById.get(lib.refs.id('Apartment'))!}
            onEditIcon={onEditIcon}
          />
        </UiContext.Provider>
      </Shell>,
    );
    const trigger = screen.getByRole('button', { name: 'More' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const item = await screen.findByRole('menuitem', { name: 'Icon and color…' });
    await act(async () => {
      fireEvent.click(item);
    });
    await waitFor(() => expect(onEditIcon).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
