// @vitest-environment jsdom
// vitest:folder_stack (WP-10.62): collections as a stack of folders. One link per collection in
// order, opening it, named by its real name and count; the count on the tab, no index; a folder's
// subcollections as chips (up to four, then "+N"), each its own link; two to a row, one to a row
// in a narrow column (a phone); every folder reaching the stack's foot; the pointer marks one
// folder active (the others go grey) and fans its newest pictures, at most three; touch does not,
// and instead shows a strip of them as the folder nears the screen; keyboard focus does; reduced
// motion keeps the color change and draws no fan; each folder's fill and ink come from its scheme.
// The parent page's strip draws the folders when its look is Folders; All collections draws the
// top-level collections, their children as chips. A folder and each of its chips take dragged
// items as the piles do (R-28); each folder's reach lies beside it on its slot, out of the
// pointer's way; the count on the tab ellipsizes inside its own span.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { folderColors, autoColor } from '@/core/page/folders';
import { buildPage } from '@/core/page/model';
import { pageBlockId } from '@/core/page/ids';
import { contrastRatio } from '@/core/page/style';
import { treeLibrary, type TreeSpec } from '@/test/tree';
import { t } from '@/messages/t';
import { fakeApp, looksOf, Shell } from './test_shell';
import { PageContext, type PageContextValue } from '@/ui/page/context';
import { ChildrenStrip } from '@/ui/page/Nested';
import { CollectionsView } from '@/ui/views/CollectionsView';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { ITEMS_MIME } from '@/ui/library/drag/payload';
import { FolderStack, newestPictures, type FolderEntry } from './FolderStack';

vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => new Map() }));

let width = 900;
let reduce = false;
let hoverable = true;
let onScreen = false;
let observed = 0;
beforeEach(() => {
  width = 900;
  reduce = false;
  hoverable = true;
  onScreen = false;
  observed = 0;
  class RO {
    constructor(private cb: ResizeObserverCallback) {}
    observe() {
      this.cb([{ contentRect: { width } } as ResizeObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
  }
  class IO {
    constructor(private cb: IntersectionObserverCallback) {}
    observe() {
      observed++;
      if (onScreen) this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', RO);
  vi.stubGlobal('IntersectionObserver', IO);
  vi.stubGlobal(
    'matchMedia',
    vi.fn((q: string) => ({
      matches: q.includes('reduced-motion')
        ? reduce
        : q === '(hover: hover)'
          ? hoverable
          : q === '(hover: none)'
            ? !hoverable
            : false,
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

const minute = (n: number) => new Date(Date.UTC(2026, 9, 1, 0, n)).toISOString();
const SPEC: TreeSpec = {
  collections: [
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
    ['Bedroom', 'Apartment'],
    ['Kitchen', 'Apartment'],
  ],
  items: [
    ['tiles', ['Bathroom'], { dominant_color: '#1f4f9a', created_at: minute(1) }],
    ['tap', ['Bathroom'], { dominant_color: '#2a5daa', created_at: minute(2) }],
    ['towel', ['Bathroom'], { dominant_color: '#3060b0', created_at: minute(3) }],
    ['mirror', ['Bathroom'], { dominant_color: '#2050a0', created_at: minute(4) }],
    ['note', ['Bathroom'], { type: 'note', created_at: minute(5) }],
    ['lamp', ['Bedroom'], { dominant_color: '#c0392b', created_at: minute(6) }],
  ],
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

function setup(
  opts: Partial<Parameters<typeof FolderStack>[0]> = {},
  over: Record<string, unknown> = {},
) {
  const lib = treeLibrary(SPEC);
  const pictures = lib.rows.items.filter((i) => i.type === 'image');
  const assets = new Map(pictures.map((i) => [i.id, [asset(i.id)]]));
  const base = fakeApp(lib.index, over as never);
  const app = {
    ...base,
    library: { ...base.library, assets },
    cache: { url: () => new Promise<string>(() => {}) },
  } as unknown as typeof base;
  const entries: FolderEntry[] = ['Bathroom', 'Bedroom', 'Kitchen'].map((ref) => ({
    collection: lib.index.collectionById.get(lib.refs.id(ref))!,
    items: lib.rows.items.filter((i) =>
      lib.rows.memberships.some((m) => m.item_id === i.id && m.collection_id === lib.refs.id(ref)),
    ),
  }));
  render(
    <Shell app={app} looks={looksOf(lib.index)}>
      <FolderStack
        entries={entries}
        dark={false}
        accent="#ec5b2a"
        label="Subcollections"
        {...opts}
      />
    </Shell>,
  );
  return { lib, assets, entries };
}

const folders = () => [...document.querySelectorAll<HTMLElement>('[data-folder]')];
const link = (f: HTMLElement) => f.querySelector<HTMLAnchorElement>('.folder-link')!;
const root = () => document.querySelector<HTMLElement>('[data-folders]')!;

describe('FolderStack', () => {
  it('draws one link per collection, in order, that opens it', () => {
    const { lib } = setup();
    const links = folders();
    expect(links.map((f) => link(f).getAttribute('href'))).toEqual(
      ['Bathroom', 'Bedroom', 'Kitchen'].map((r) => `#/c/${lib.refs.id(r)}`),
    );
    expect(
      screen.getByRole('link', { name: t('home.cardLabel', { name: 'Bathroom', count: 5 }) }),
    ).toBeTruthy();
    // The real name is in the DOM; lowercase is CSS only.
    expect(links[0].querySelector('.folder-name')!.textContent).toBe('Bathroom');
    expect(links[2].querySelector('.folder-count')!.textContent).toBe(
      t('home.itemCount', { count: 0 }),
    );
    expect(screen.getByRole('list', { name: 'Subcollections' })).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('shows each folder’s count on its tab and no index', () => {
    setup();
    expect(folders().map((a) => a.querySelector('.folder-count')!.textContent)).toEqual(
      [5, 1, 0].map((count) => t('home.itemCount', { count })),
    );
    expect(document.querySelector('.folder-index')).toBeNull();
    // The name line holds the name alone: its right side stays clean.
    expect(folders()[0].querySelector('.folder-content .folder-count')).toBeNull();
    // Everything the folder shows is the link's label; the words are hidden from it.
    expect(folders()[0].querySelector('.folder-name')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('draws a folder’s subcollections as chips, up to four, then +N', () => {
    const { entries } = setup();
    cleanup();
    const kid = (name: string, n: number) => ({
      collection: { ...entries[1].collection, id: `kid-${name}`, name } as Row,
      count: n,
    });
    const kids = ['Linen', 'Pillows', 'Lamps', 'Rugs', 'Frames', 'Plants'].map((n, i) =>
      kid(n, i + 1),
    );
    setup({
      entries: [{ ...entries[0], kids: kids.slice(0, 2) }, { ...entries[1], kids }, entries[2]],
    });
    const [bath, bed, kitchen] = folders();
    expect(root().hasAttribute('data-kids')).toBe(true);
    const chips = (f: HTMLElement) =>
      [...f.querySelectorAll<HTMLAnchorElement>('a.folder-kid')].map((a) => [
        a.getAttribute('href'),
        a.textContent,
      ]);
    expect(chips(bath)).toEqual([
      ['#/c/kid-Linen', 'Linen1'],
      ['#/c/kid-Pillows', 'Pillows2'],
    ]);
    expect(bath.querySelector('[data-folder-more]')).toBeNull();
    expect(chips(bed).map(([h]) => h)).toEqual(
      ['Linen', 'Pillows', 'Lamps', 'Rugs'].map((n) => `#/c/kid-${n}`),
    );
    expect(bed.querySelector('[data-folder-more]')!.textContent).toBe(
      t('folders.more', { count: 2 }) + t('folders.moreLabel', { count: 2 }),
    );
    expect(screen.getByRole('list', { name: t('folders.kids', { name: 'Bedroom' }) })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: t('home.cardLabel', { name: 'Rugs', count: 4 }) }),
    ).toBeTruthy();
    expect(kitchen.querySelector('.folder-kids')).toBeNull();
    // A chip lies above the folder's link, not inside it (no link in a link).
    expect(link(bed).querySelector('a')).toBeNull();
    // The pointer moving onto a chip keeps its folder active.
    fireEvent.pointerEnter(bed.querySelector('a.folder-kid')!, { pointerType: 'mouse' });
    expect(bed.classList.contains('is-active')).toBe(true);
  });

  it('reaches every folder down to the stack’s foot', () => {
    width = 900;
    setup();
    const rows = [...document.querySelectorAll<HTMLElement>('.folders-row')];
    expect(rows.map((r) => r.style.getPropertyValue('--below'))).toEqual(['1', '0']);
    const reaches = [...document.querySelectorAll<HTMLElement>('.folder-under')];
    expect(reaches).toHaveLength(3);
    // The reach lies beside its folder on the slot, never inside the folder that lifts, tilts and
    // takes the pointer (the CSS gives it no pointer events): a row gap shows it, inert.
    for (const [i, under] of reaches.entries()) {
      expect(under.parentElement!.classList.contains('folder-slot')).toBe(true);
      expect(under.closest('[data-folder]')).toBeNull();
      expect(under.getAttribute('aria-hidden')).toBe('true');
      expect(under.style.getPropertyValue('--fill')).toBe(
        folders()[i].style.getPropertyValue('--fill'),
      );
    }
    fireEvent.pointerEnter(reaches[0], { pointerType: 'mouse' });
    expect(root().hasAttribute('data-active')).toBe(false);
  });

  it('ellipsizes a long count inside its own span on the tab', () => {
    setup();
    const count = folders()[0].querySelector('.folder-count')!;
    const text = count.querySelector(':scope > .folder-count-text');
    expect(text).not.toBeNull();
    expect(text!.textContent).toBe(count.textContent);
  });

  it('takes dragged items as the piles do, and so does each chip', async () => {
    const setMembership = vi.fn(async () => undefined);
    const notify = vi.fn();
    const { entries } = setup({}, { organize: { setMembership }, notify });
    cleanup();
    const [bath, bed, kitchen] = entries;
    const { lib } = setup(
      { entries: [{ ...bath, kids: [{ collection: kitchen.collection, count: 0 }] }, bed] },
      { organize: { setMembership }, notify },
    );
    const [folder] = folders();
    const chip = folder.querySelector<HTMLElement>('a.folder-kid')!;
    const item = lib.refs.id('lamp');
    const dt = () => {
      const data = new Map([[ITEMS_MIME, JSON.stringify({ ids: [item] })]]);
      return {
        types: [...data.keys()],
        getData: (k: string) => data.get(k) ?? '',
        dropEffect: 'none',
      };
    };
    // Over the folder (its link): the folder lights, in its collection's accent.
    expect(folder.getAttribute('data-drop-target')).toBe('collection');
    expect(folder.style.getPropertyValue('--drop-accent')).not.toBe('');
    // Its colors stay on it beside the drop's.
    expect(folder.style.getPropertyValue('--fill')).not.toBe('');
    const over = dt();
    fireEvent.dragEnter(link(folder), { dataTransfer: over });
    fireEvent.dragOver(link(folder), { dataTransfer: over });
    expect(folder.hasAttribute('data-drop-over')).toBe(true);
    // Onto a chip: the chip lights, the folder no longer does.
    fireEvent.dragEnter(chip, { dataTransfer: over });
    fireEvent.dragLeave(link(folder), { dataTransfer: over });
    expect(chip.hasAttribute('data-drop-over')).toBe(true);
    expect(folder.hasAttribute('data-drop-over')).toBe(false);
    // A drop on the chip adds to the chip's collection only.
    await act(async () => {
      fireEvent.drop(chip, { dataTransfer: over });
    });
    expect(setMembership).toHaveBeenCalledTimes(1);
    expect(setMembership).toHaveBeenLastCalledWith(true, [item], kitchen.collection.id);
    expect(chip.hasAttribute('data-drop-over')).toBe(false);
    expect(folder.hasAttribute('data-drop-over')).toBe(false);
    // A drop on the folder adds to the folder's collection.
    const next = dt();
    fireEvent.dragEnter(link(folder), { dataTransfer: next });
    await act(async () => {
      fireEvent.drop(link(folder), { dataTransfer: next });
    });
    expect(setMembership).toHaveBeenLastCalledWith(true, [item], bath.collection.id);
    expect(folder.hasAttribute('data-drop-over')).toBe(false);
    expect(notify.mock.calls.at(-1)![0]).toBe(
      t('drag.added', { count: 1, name: bath.collection.name as string }),
    );
  });

  it('lays two to a row, later rows on top; one to a row on a phone', () => {
    setup();
    expect(root().dataset.cols).toBe('2');
    expect(root().classList.contains('is-single')).toBe(false);
    const rows = [...document.querySelectorAll<HTMLElement>('.folders-row')];
    expect(rows.map((r) => r.querySelectorAll('[data-folder]').length)).toEqual([2, 1]);
    expect(rows.map((r) => Number(r.style.zIndex))).toEqual([1, 2]);
    // A lone last folder spans the stack, so the stack ends in one straight edge.
    const slots = [...document.querySelectorAll<HTMLElement>('.folder-slot')];
    expect(slots.map((e) => e.style.flexBasis)).toEqual([
      'calc(57% - 5px)',
      'calc(43% - 5px)',
      'calc(100% - 0px)',
    ]);
    cleanup();
    width = 390;
    setup();
    expect(root().dataset.cols).toBe('1');
    expect(root().classList.contains('is-single')).toBe(true);
    expect(document.querySelectorAll('.folders-row')).toHaveLength(3);
  });

  it('fans the hovered folder’s three newest pictures and greys the others', () => {
    const { lib } = setup();
    const [bath, bed, kitchen] = folders();
    expect(root().hasAttribute('data-active')).toBe(false);
    // No fan is mounted (nor its pictures fetched) before a folder's first hover.
    expect(document.querySelector('.folder-fan')).toBeNull();
    fireEvent.pointerEnter(bath, { pointerType: 'mouse' });
    expect(root().hasAttribute('data-active')).toBe(true);
    expect(bath.classList.contains('is-active')).toBe(true);
    expect(bed.classList.contains('is-active')).toBe(false);
    const fan = [...bath.querySelectorAll('[data-folder-pic]')].map((e) =>
      e.getAttribute('data-folder-pic'),
    );
    expect(fan).toEqual(['mirror', 'towel', 'tap'].map((r) => lib.refs.id(r)));
    expect(bed.querySelector('.folder-fan')).toBeNull();
    fireEvent.pointerLeave(bath, { pointerType: 'mouse' });
    expect(root().hasAttribute('data-active')).toBe(false);
    // The fan stays mounted once primed, to rise again without a refetch.
    expect(bath.querySelectorAll('[data-folder-pic]')).toHaveLength(3);
    // Fewer pictures fan what there is, or none.
    fireEvent.pointerEnter(bed, { pointerType: 'mouse' });
    expect(bed.querySelectorAll('[data-folder-pic]')).toHaveLength(1);
    fireEvent.pointerEnter(kitchen, { pointerType: 'mouse' });
    expect(kitchen.querySelector('.folder-fan')).toBeNull();
  });

  it('does not hover on touch; a tap just follows the link', () => {
    setup();
    fireEvent.pointerEnter(folders()[0], { pointerType: 'touch' });
    expect(root().hasAttribute('data-active')).toBe(false);
    expect(document.querySelector('.folder-fan')).toBeNull();
  });

  it('mounts no fan on a device that cannot hover', () => {
    hoverable = false;
    setup();
    fireEvent.pointerEnter(folders()[0], { pointerType: 'mouse' });
    expect(document.querySelector('.folder-fan')).toBeNull();
  });

  it('shows a strip of the newest pictures on touch, once the folder nears the screen', () => {
    hoverable = false;
    setup();
    expect(root().hasAttribute('data-thumbs')).toBe(true);
    // Not before it nears the screen: off screen, nothing is fetched.
    expect(document.querySelector('[data-folder-thumbs]')).toBeNull();
    // Only the folders with pictures watch for it.
    expect(observed).toBe(2);
    cleanup();
    onScreen = true;
    const { lib } = setup();
    const [bath, bed, kitchen] = folders();
    expect(
      [...bath.querySelectorAll('[data-folder-thumb]')].map((e) =>
        e.getAttribute('data-folder-thumb'),
      ),
    ).toEqual(['mirror', 'towel', 'tap'].map((r) => lib.refs.id(r)));
    expect(bed.querySelectorAll('[data-folder-thumb]')).toHaveLength(1);
    expect(kitchen.querySelector('[data-folder-thumbs]')).toBeNull();
  });

  it('shows no strip on a device that hovers: it keeps the fan', () => {
    onScreen = true;
    setup();
    expect(root().hasAttribute('data-thumbs')).toBe(false);
    expect(document.querySelector('[data-folder-thumbs]')).toBeNull();
    expect(observed).toBe(0);
  });

  it('brings a focused row above every row, however many', () => {
    setup();
    expect(root().style.getPropertyValue('--front')).toBe('3');
  });

  it('marks a folder active on keyboard focus, not on a tap’s', () => {
    setup();
    const [first, second] = folders();
    // A tap focuses without :focus-visible.
    vi.spyOn(first, 'matches').mockReturnValue(false);
    fireEvent.focus(first);
    expect(root().hasAttribute('data-active')).toBe(false);
    vi.spyOn(second, 'matches').mockImplementation((q) => q === ':focus-visible');
    fireEvent.focus(second);
    expect(second.classList.contains('is-active')).toBe(true);
    fireEvent.blur(second);
    expect(root().hasAttribute('data-active')).toBe(false);
  });

  it('tilts toward the pointer in tilt mode', () => {
    setup({ hover: 'tilt' });
    const a = folders()[0];
    a.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    fireEvent.pointerEnter(a, { pointerType: 'mouse' });
    fireEvent.pointerMove(a, { pointerType: 'mouse', clientX: 200, clientY: 0 });
    expect(a.classList.contains('is-tilt')).toBe(true);
    expect(a.style.getPropertyValue('--ry')).toBe('7.00deg');
    expect(a.style.getPropertyValue('--rx')).toBe('5.00deg');
  });

  it('keeps only the color change under reduced motion: no fan, no tilt', () => {
    reduce = true;
    setup({ hover: 'tilt' });
    expect(root().hasAttribute('data-reduced')).toBe(true);
    const a = folders()[0];
    fireEvent.pointerEnter(a, { pointerType: 'mouse' });
    expect(root().hasAttribute('data-active')).toBe(true);
    expect(document.querySelector('.folder-fan')).toBeNull();
    expect(a.classList.contains('is-tilt')).toBe(false);
    fireEvent.pointerMove(a, { pointerType: 'mouse', clientX: 10, clientY: 10 });
    expect(a.style.getPropertyValue('--ry')).toBe('');
  });

  it('colors each folder from its scheme, with ink that reads', () => {
    const { lib, assets, entries } = setup();
    const sources = entries.map((e) => ({
      id: e.collection.id,
      color: autoColor(
        null,
        newestPictures(e.items, assets, 8).map((p) => p.dominant),
      ),
    }));
    const want = folderColors(sources, 'auto', { dark: false, accent: '#ec5b2a' });
    folders().forEach((a, i) => {
      expect(a.style.getPropertyValue('--fill')).toBe(want[i].fill);
      expect(
        contrastRatio(a.style.getPropertyValue('--folder-ink'), want[i].fill),
      ).toBeGreaterThanOrEqual(4.5);
    });
    expect(lib.refs.id('Kitchen')).toBe(entries[2].collection.id);
    cleanup();
    setup({ palette: 'pastel', dark: true });
    const pastel = folderColors(sources, 'pastel', { dark: true, accent: '#ec5b2a' });
    expect(folders().map((a) => a.style.getPropertyValue('--fill'))).toEqual(
      pastel.map((c) => c.fill),
    );
  });
});

describe('the parent page’s strip', () => {
  function page(props: Record<string, unknown>) {
    const lib = treeLibrary(SPEC);
    const pg = buildPage({
      collectionId: lib.refs.id('Apartment'),
      blocks: [
        {
          id: pageBlockId(lib.refs.id('Apartment')),
          collection_id: lib.refs.id('Apartment'),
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
    const ctx = {
      collectionId: lib.refs.id('Apartment'),
      page: pg,
      style: pg.style,
    } as unknown as PageContextValue;
    const base = fakeApp(lib.index);
    render(
      <Shell
        app={{ ...base, cache: { url: () => new Promise(() => {}) } } as unknown as typeof base}
      >
        <PageContext.Provider value={ctx}>
          <ChildrenStrip />
        </PageContext.Provider>
      </Shell>,
    );
    return lib;
  }

  it('draws cards by default and folders when the look is Folders', () => {
    page({});
    const strip = document.querySelector<HTMLElement>('[data-children-strip]')!;
    expect(strip.dataset.childrenLook).toBe('cards');
    expect(strip.querySelectorAll('[data-collection-card]')).toHaveLength(3);
    expect(strip.querySelector('[data-folders]')).toBeNull();
    cleanup();
    const lib = page({ children_look: 'folders', children_hover: 'tilt' });
    const folders = document.querySelector<HTMLElement>('[data-children-strip] [data-folders]')!;
    expect(folders.dataset.hover).toBe('tilt');
    expect(
      [...folders.querySelectorAll('[data-folder]')].map((a) => a.getAttribute('data-folder')),
    ).toEqual(['Bathroom', 'Bedroom', 'Kitchen'].map((r) => lib.refs.id(r)));
    expect(document.querySelector('[data-collection-card]')).toBeNull();
  });

  it('draws nothing with the strip off', () => {
    page({ children_look: 'folders', children_strip: false });
    expect(document.querySelector('[data-children-strip]')).toBeNull();
  });
});

describe('All collections as folders', () => {
  it('draws the top-level collections as folders, their children as chips', () => {
    const lib = treeLibrary({
      collections: [
        ['Apartment', null],
        ['Bathroom', 'Apartment'],
        ['Bedroom', 'Apartment'],
        ['Shelf', 'Bedroom'],
        ['Trips', null],
      ],
      items: [['tiles', ['Bathroom'], { dominant_color: '#1f4f9a' }]],
    });
    const base = fakeApp(lib.index, {
      prefs: { ...DEFAULT_PREFS, collectionsLook: 'folders' },
    } as never);
    render(
      <Shell
        app={{ ...base, cache: { url: () => new Promise(() => {}) } } as unknown as typeof base}
        looks={looksOf(lib.index)}
      >
        <CollectionsView />
      </Shell>,
    );
    expect(folders().map((f) => f.getAttribute('data-folder'))).toEqual(
      ['Apartment', 'Trips'].map((r) => lib.refs.id(r)),
    );
    const [apartment, trips] = folders();
    expect(
      [...apartment.querySelectorAll('[data-folder-kid]')].map((a) =>
        a.getAttribute('data-folder-kid'),
      ),
    ).toEqual(['Bathroom', 'Bedroom'].map((r) => lib.refs.id(r)));
    expect(apartment.querySelector('[data-folder-kid] .folder-kid-count')!.textContent).toBe('1');
    expect(trips.querySelector('.folder-kids')).toBeNull();
    // The switch's checked option is filled as on a collection page's header.
    expect(
      screen
        .getByRole('radiogroup', { name: t('piles.look') })
        .classList.contains('folders-switch'),
    ).toBe(true);
  });
});
