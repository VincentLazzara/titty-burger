// @vitest-environment jsdom
// vitest:sidebar_tree (WP-10.32, ADR-0018 §2, §6; batch 3 B2): the sidebar draws the tree indented
// by depth with a remembered chevron (also when storage throws); each row's icon (a tile at the
// top and on parents, the bare glyph on a child), the guide lines of an open group and a closed
// parent's tiny tiles (2026-11-21); the Collections head opens All collections and never folds; a
// refused drop writes nothing; Undo restores parent and order; breadcrumbs collapse past three
// links.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t as message } from '@/messages/t';
import type { Row } from '@saver/extension/sync/merge';
import { Organizer } from '@/core/organize';
import { buildHierarchy, MAX_COLLECTION_DEPTH } from '@/core/hierarchy';
import { LibraryIndex } from '@/core/scope';
import { offlineAccount, seed } from '@/test/account';
import { treeLibrary } from '@/test/tree';
import { parseRoute } from '@/ui/route';
import { fakeApp, looksOf, Shell } from '@/ui/home/test_shell';
import { crumbs } from '@/ui/page/Breadcrumbs';
import { Sidebar } from './Sidebar';
import { moveCollectionTo } from './collection_moves';
import { EXPANDED_KEY, planDrop } from './sidebar_tree';

vi.mock('@/ui/auctions/useEndingSoon', () => ({
  useEndingSoon: () => ({ count: 0, level: 'calm' }),
}));
vi.mock('@/ui/library/SyncStatus', () => ({ SyncStatus: () => null }));
vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
const NO_STYLES = new Map();
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => NO_STYLES }));
vi.mock('@/ui/library/drag/useCollectionDropTarget', () => ({
  useCollectionDropTarget: () => ({ props: { style: {} }, over: false, label: null }),
}));
vi.mock('@/ui/library/organize/SidebarMenus', () => ({
  CollectionMenu: () => null,
  TagMenu: () => null,
  NewCollectionButton: () => null,
}));

const spec = {
  collections: [
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
    ['Sink', 'Bathroom'],
    ['Bedroom', 'Apartment'],
    ['Office', null],
  ] as [string, string | null][],
  items: [] as [string, string[]][],
};

beforeEach(() => {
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
  vi.restoreAllMocks();
});

function renderTree(hash = '#/') {
  const lib = treeLibrary(spec);
  render(
    <Shell app={fakeApp(lib.index)} looks={looksOf(lib.index)}>
      <Sidebar route={parseRoute(hash)} />
    </Shell>,
  );
  return lib;
}

// The name is the link's first `.truncate` (as e2e/nested.ts reads it): a closed parent's link
// also says ", 2 subcollections" to a screen reader, after the name.
const rows = () =>
  [...document.querySelectorAll('[data-place="collection"] a')].map((a) => [
    a.querySelector('.truncate')?.textContent,
    Number(a.getAttribute('data-depth')),
  ]);

describe('sidebar tree', () => {
  it('indents each collection by its depth', () => {
    renderTree();
    expect(rows()).toEqual([
      ['Apartment', 0],
      ['Bathroom', 1],
      ['Sink', 2],
      ['Bedroom', 1],
      ['Office', 0],
    ]);
    const pad = (name: string) =>
      (screen.getByText(name).closest('a') as HTMLElement).style.paddingLeft;
    expect(pad('Apartment')).toBe('22px');
    expect(pad('Sink')).toBe('46px');
  });

  it('folds by the chevron and remembers it', () => {
    renderTree();
    fireEvent.click(screen.getByRole('button', { name: /Hide Bathroom/ }));
    expect(rows().map((r) => r[0])).toEqual(['Apartment', 'Bathroom', 'Bedroom', 'Office']);
    const stored = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '{}') as Record<
      string,
      boolean
    >;
    expect(Object.values(stored)).toEqual([false]);
    cleanup();
    renderTree();
    expect(rows().map((r) => r[0])).toEqual(['Apartment', 'Bathroom', 'Bedroom', 'Office']);
    expect(
      screen.getByRole('button', { name: /Show Bathroom/ }).getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('opens the ancestors of the page on show', () => {
    const lib = treeLibrary(spec);
    localStorage.setItem(EXPANDED_KEY, JSON.stringify({ [lib.refs.id('Bathroom')]: false }));
    cleanup();
    renderTree(`#/c/${lib.refs.id('Sink')}`);
    expect(rows().map((r) => r[0])).toContain('Sink');
  });

  it('still draws and folds when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    renderTree();
    expect(rows()).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: /Hide Apartment/ }));
    expect(rows().map((r) => r[0])).toEqual(['Apartment', 'Office']);
  });

  it('has a Collections head that links All collections and never folds (B2)', () => {
    renderTree();
    const head = document.querySelector('[data-section="collections"] .sb-section-head')!;
    expect(head.tagName).toBe('A');
    expect(head.getAttribute('href')).toBe('#/collections');
    expect(head.querySelector('.sb-chevron')).toBeNull();
  });
});

describe('icons in the tree (2026-11-21, mockup A)', () => {
  const link = (name: string) =>
    [...document.querySelectorAll<HTMLElement>('[data-place="collection"] a')].find(
      (a) => a.querySelector('.truncate')?.textContent === name,
    )!;

  it('leads a top-level or parent row with a tile and a child row with its bare glyph', () => {
    renderTree();
    const variant = (name: string) =>
      link(name).querySelector('.sb-mark .ci-tile')?.getAttribute('data-variant');
    expect(variant('Apartment')).toBe('tile');
    expect(variant('Office')).toBe('tile');
    expect(variant('Bathroom')).toBe('tile');
    expect(variant('Sink')).toBe('glyph');
    expect(variant('Bedroom')).toBe('glyph');
    // The indent is unchanged, and an icon adds no text to the link.
    expect(link('Bedroom').style.paddingLeft).toBe('34px');
    expect(link('Office').textContent).toBe('Office0');
  });

  it('draws a guide line per ancestor level in that ancestor’s colour, none at the top', () => {
    const lib = renderTree();
    const looks = looksOf(lib.index);
    const accent = (name: string) => looks.get(lib.refs.id(name))!.accent;
    expect(link('Apartment').hasAttribute('data-guides')).toBe(false);
    const bed = link('Bedroom').style.getPropertyValue('--sb-guides');
    expect(bed).toContain(`color-mix(in oklab, ${accent('Apartment')} 30%, transparent)`);
    expect(bed).toContain('10px 0 / 1px 100%');
    const sink = link('Sink').style.getPropertyValue('--sb-guides');
    expect(sink.split('linear-gradient')).toHaveLength(3);
    expect(sink).toContain(`${accent('Bathroom')} 30%`);
    expect(sink).toContain('22px 0 / 1px 100%');
  });

  it('shows a closed parent’s children as tiny tiles after its name, and says how many', () => {
    renderTree();
    expect(link('Apartment').querySelector('[data-kids]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Hide Apartment/ }));
    const apt = link('Apartment');
    const kids = apt.querySelector('[data-kids]')!;
    expect(kids.getAttribute('aria-hidden')).toBe('true');
    expect(kids.querySelectorAll('.ci-tile[data-variant="mini"]')).toHaveLength(2);
    expect(kids.textContent).toBe('');
    expect(apt.querySelector('.sr-only')?.textContent).toBe(', 2 subcollections');
    // The minis come after the name; the name stays the first .truncate.
    expect(
      apt.querySelector('.truncate')!.compareDocumentPosition(kids) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows at most three children and a +N chip drawn by CSS', () => {
    const lib = treeLibrary({
      collections: [
        ['House', null],
        ['A', 'House'],
        ['B', 'House'],
        ['C', 'House'],
        ['D', 'House'],
        ['E', 'House'],
      ],
      items: [],
    });
    localStorage.setItem(EXPANDED_KEY, JSON.stringify({ [lib.refs.id('House')]: false }));
    render(
      <Shell app={fakeApp(lib.index)} looks={looksOf(lib.index)}>
        <Sidebar route={parseRoute('#/')} />
      </Shell>,
    );
    const house = link('House');
    expect(house.querySelectorAll('[data-kids] .ci-tile')).toHaveLength(3);
    const more = house.querySelector('.sb-kids-more')!;
    expect(more.getAttribute('data-text')).toBe('+2');
    expect(more.textContent).toBe('');
    expect(house.querySelector('.sr-only')?.textContent).toBe(', 5 subcollections');
  });
});

describe('dropping a collection', () => {
  const { refs, h } = treeLibrary(spec);
  const id = refs.id.bind(refs);

  it('nests inside, orders before and after, and refuses itself and its descendants', () => {
    expect(planDrop(h, id('Office'), id('Sink'), 'inside')).toEqual({ parent: id('Sink') });
    expect(planDrop(h, id('Office'), id('Bedroom'), 'before')).toEqual({
      parent: id('Apartment'),
      index: 1,
    });
    expect(planDrop(h, id('Office'), id('Bathroom'), 'after')).toEqual({
      parent: id('Apartment'),
      index: 1,
    });
    expect(planDrop(h, id('Apartment'), id('Sink'), 'inside')).toBeNull();
    expect(planDrop(h, id('Apartment'), id('Sink'), 'after')).toBeNull();
    expect(planDrop(h, id('Bathroom'), id('Bathroom'), 'inside')).toBeNull();
  });
});

describe('moves with Undo', () => {
  async function setup() {
    const t = treeLibrary(spec);
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(
      account,
      t.rows.collections.map((row) => ({
        entity: 'collections',
        row: { ...row, field_versions: {} },
      })),
    );
    const organize = new Organizer(account);
    const notes: { message: string; undo?: () => void }[] = [];
    const index = async () =>
      new LibraryIndex({
        items: [],
        collections: await account.store.rows('collections'),
        item_collections: [],
        item_tags: [],
        reading_content: [],
      });
    const app = async () => ({
      organize,
      library: { index: await index() },
      notify: (message: string, opts?: unknown) =>
        notes.push({ message, undo: (opts as { action?: { run(): void } })?.action?.run }),
    });
    const tree = async () => buildHierarchy(await account.store.rows('collections'));
    return { t, account, app, notes, tree };
  }

  it('Undo restores the parent and the order', async () => {
    const { t, app, notes, tree } = await setup();
    const id = t.refs.id.bind(t.refs);
    expect(await moveCollectionTo(await app(), id('Bedroom'), null, 0)).toBe(true);
    expect(notes.at(-1)?.message).toBe('Moved Bedroom to the top level');
    let h = await tree();
    expect(h.children(null).map((c: Row) => c.name)).toEqual(['Bedroom', 'Apartment', 'Office']);
    notes.at(-1)!.undo!();
    await new Promise((r) => setTimeout(r, 20));
    h = await tree();
    expect(h.children(id('Apartment')).map((c: Row) => c.name)).toEqual(['Bathroom', 'Bedroom']);
    expect(await moveCollectionTo(await app(), id('Office'), id('Sink'))).toBe(true);
    expect(notes.at(-1)?.message).toBe('Moved Office into Sink');
  });

  it('a refused move writes nothing and says why', async () => {
    const { t, account, app, notes } = await setup();
    const id = t.refs.id.bind(t.refs);
    const before = JSON.stringify(await account.store.rows('collections'));
    expect(await moveCollectionTo(await app(), id('Apartment'), id('Sink'))).toBe(false);
    expect(JSON.stringify(await account.store.rows('collections'))).toBe(before);
    expect(notes.map((n) => n.message)).toEqual(["A collection can't go inside itself."]);
  });

  it('a move past the server’s depth bound is refused with its reason', async () => {
    const { account, app, notes, t } = await setup();
    // A chain under Office down to the deepest level the server takes; Bedroom under its end.
    let parent = t.refs.id('Office');
    for (let i = 1; i <= MAX_COLLECTION_DEPTH; i++) {
      const cid = `0192f0c3-0000-7000-8000-${(0xd00 + i).toString(16).padStart(12, '0')}`;
      await account.write('collections', cid, { name: `L${i}`, parent_id: parent, sort_key: 'V' });
      parent = cid;
    }
    const before = JSON.stringify(await account.store.rows('collections'));
    expect(await moveCollectionTo(await app(), t.refs.id('Bedroom'), parent)).toBe(false);
    expect(JSON.stringify(await account.store.rows('collections'))).toBe(before);
    expect(notes.at(-1)?.message).toBe(
      message('organize.error.nesting_too_deep', { max: MAX_COLLECTION_DEPTH }),
    );
  });
});

describe('breadcrumbs', () => {
  const r = (n: string): Row => ({ id: n, name: n });
  it('show every ancestor up to three, then fold the middle into one menu', () => {
    expect(crumbs([r('a'), r('b'), r('c')]).map((c) => c.kind)).toEqual(['link', 'link', 'link']);
    const folded = crumbs([r('a'), r('b'), r('c'), r('d'), r('e')]);
    expect(
      folded.map((c) => (c.kind === 'link' ? c.row.id : c.rows.map((x) => x.id).join())),
    ).toEqual(['a', 'b,c', 'd', 'e']);
  });
});
