// @vitest-environment jsdom
// vitest:sidebar_nav (WP-10.21, R-05, R-08, R-37, R-49, 07 §4.1): the sidebar's order (Everything
// after Home, 2026-11-21); the logo links Home; a folded section keeps its chevron and shows its
// count; the selected collection row has its wash and the others none, and its icon tile is in
// the look's accent; the rail's entries, its collection tiles and their tooltips; the Auctions
// badge follows useEndingSoon.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseRoute } from '@/ui/route';
import { Rail, RAIL_COLLECTIONS, Sidebar } from '@/ui/library/Sidebar';
import { fakeApp, looksOf, Shell, shellLibrary } from './test_shell';

const ending = vi.hoisted(() => ({ value: { count: 0, level: 'calm' } }));

vi.mock('@/ui/auctions/useEndingSoon', () => ({ useEndingSoon: () => ending.value }));
vi.mock('@/ui/library/SyncStatus', () => ({ SyncStatus: () => null }));
vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
vi.mock('@/ui/library/organize/SidebarMenus', () => ({
  CollectionMenu: () => null,
  TagMenu: () => null,
  NewCollectionButton: () => null,
}));
vi.mock('@/ui/library/drag/useCollectionDropTarget', () => ({
  useCollectionDropTarget: () => ({
    props: { style: {}, 'data-drop-target': 'collection' },
    over: false,
    label: null,
  }),
}));

beforeEach(() => {
  localStorage.clear();
  ending.value = { count: 0, level: 'calm' };
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

function renderSidebar(hash = '#/', looks = true) {
  const lib = shellLibrary();
  const app = fakeApp(lib.index);
  render(
    <Shell app={app} looks={looks ? looksOf(lib.index) : null}>
      <Sidebar route={parseRoute(hash)} onCollapse={() => {}} />
    </Shell>,
  );
  return lib;
}

const places = () =>
  [...document.querySelectorAll('[data-place], [data-section]')].map(
    (el) => el.getAttribute('data-place') ?? `section:${el.getAttribute('data-section')}`,
  );

describe('sidebar navigation', () => {
  it('orders Home, Everything, Auctions, Collections (All collections last), Types, Tags, Trash', () => {
    renderSidebar();
    expect(places()).toEqual([
      'home',
      'everything',
      'auctions',
      'section:collections',
      'collection',
      'collection',
      'collection',
      'all-collections',
      'section:types',
      'type',
      'type',
      'type',
      'type',
      'section:tags',
      'tag',
      'trash',
    ]);
    const nav = screen.getByRole('navigation');
    for (const gone of ['Inbox', 'Favorites', 'Serendipity', 'Priority list', 'All '])
      expect(within(nav).queryByText(gone)).toBeNull();
    // The search sits above the list, pinned outside it.
    const field = nav.querySelector('input[data-search]')!;
    expect(field.getAttribute('placeholder')).toMatch(/^Search/);
    expect(field.closest('.sb-scroll')).toBeNull();
  });

  it('puts Read later with Home and Auctions, not under Types (the design review, SR 01)', () => {
    renderSidebar('#/later/read');
    expect(places().slice(0, 5)).toEqual([
      'home',
      'everything',
      'auctions',
      'later',
      'section:collections',
    ]);
    const later = document.querySelector('[data-place="later"] a')!;
    // Its Read side is still Read later.
    expect(later.getAttribute('aria-current')).toBe('page');
    expect(later.closest('[data-section="types"]')).toBeNull();
  });

  it('links the logo and wordmark Home, and marks Home as the current place', () => {
    renderSidebar('#/inbox');
    const logo = screen.getByRole('link', { name: 'Saver, go Home' });
    expect(logo.getAttribute('href')).toBe('#/');
    expect(logo.textContent).toContain('Saver');
    const home = document.querySelector('[data-place="home"] a')!;
    expect(home.getAttribute('aria-current')).toBe('page');
  });

  it('keeps the chevron of a folded section and shows its count', () => {
    localStorage.setItem('saver.sidebar.sections', JSON.stringify({ types: false }));
    renderSidebar();
    const types = document.querySelector('[data-section="types"]')!;
    expect(types.hasAttribute('data-open')).toBe(false);
    expect(types.querySelector('[data-folded-count]')?.textContent).toBe('· 4');
    expect(types.querySelector('.sb-chevron')).not.toBeNull();
    const head = within(types as HTMLElement).getByRole('button');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(head);
    expect(types.hasAttribute('data-open')).toBe(true);
    expect(types.querySelector('[data-folded-count]')).toBeNull();
    expect(JSON.parse(localStorage.getItem('saver.sidebar.sections')!)).toEqual({ types: true });
  });

  it('washes the selected collection row in its look (full), the others only as a hint', () => {
    const lib = shellLibrary();
    const app = fakeApp(lib.index);
    const id = lib.collections[1].id;
    render(
      <Shell app={app} looks={looksOf(lib.index)}>
        <Sidebar route={parseRoute(`#/c/${id}`)} />
      </Shell>,
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[data-place="collection"]')];
    const current = rows.find((r) => r.querySelector('a')?.getAttribute('aria-current'))!;
    expect(current.textContent).toContain('Home');
    expect(current.querySelector('[data-row-wash]')?.hasAttribute('data-selected')).toBe(true);
    expect(
      current.querySelector('.theme-surface[data-variant="row"]')?.getAttribute('data-strength'),
    ).toBe('full');
    for (const other of rows.filter((r) => r !== current)) {
      expect(other.querySelector('[data-row-wash]')?.hasAttribute('data-selected')).toBe(false);
      expect(other.querySelector('.theme-surface')?.getAttribute('data-strength')).toBe('hint');
    }
    // The icon tile (a top-level row's) is in the look's accent, on its tint (no fill of its own).
    const tile = current.querySelector<HTMLElement>('.sb-mark .ci-tile')!;
    expect(tile.getAttribute('data-variant')).toBe('tile');
    expect(tile.hasAttribute('data-tint')).toBe(true);
    expect(tile.style.getPropertyValue('--ci-fg')).toBe(looksOf(lib.index).get(id)!.accent);
    // "Home" names a keyword: its glyph, drawn without a text node in the link.
    expect(tile.getAttribute('data-kind')).toBe('glyph');
    expect(current.querySelector('a')!.textContent!.replace(/\d+$/, '')).toBe('Home');
  });

  it('has an Everything entry with every item, current while Home shows Everything', () => {
    const lib = renderSidebar('#/all');
    const everything = document.querySelector('[data-place="everything"] a')!;
    expect(everything.getAttribute('href')).toBe('#/all');
    expect(everything.textContent).toBe(`Everything${lib.items.length}`);
    expect(everything.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[data-place="home"] a')!.hasAttribute('aria-current')).toBe(
      false,
    );
    cleanup();
    renderSidebar('#/');
    expect(
      document.querySelector('[data-place="everything"] a')!.hasAttribute('aria-current'),
    ).toBe(false);
    expect(document.querySelector('[data-place="home"] a')!.getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('shows the Auctions badge from useEndingSoon, hidden at zero', () => {
    renderSidebar();
    expect(document.querySelector('[data-auction-badge]')).toBeNull();
    cleanup();
    ending.value = { count: 3, level: 'hour' };
    renderSidebar();
    const badge = document.querySelector('[data-place="auctions"] [data-auction-badge]')!;
    expect(badge.textContent).toContain('3');
    expect(badge.getAttribute('data-level')).toBe('hour');
  });
});

describe('the rail', () => {
  it('links Home from the logo and lists Search, Home, Auctions, All collections, Trash', async () => {
    const lib = shellLibrary(10);
    const app = fakeApp(lib.index);
    const onSearch = vi.fn();
    const onExpand = vi.fn();
    ending.value = { count: 2, level: 'now' };
    render(
      <Shell app={app} looks={looksOf(lib.index)}>
        <Rail route={parseRoute('#/')} onExpand={onExpand} onSearch={onSearch} />
      </Shell>,
    );
    const links = screen
      .getAllByRole('link')
      .map((a) => [a.getAttribute('aria-label'), a.getAttribute('href')]);
    expect(links.slice(0, 5)).toEqual([
      ['Saver, go Home', '#/'],
      ['Home', '#/'],
      ['Auctions', '#/auctions'],
      ['All collections', '#/collections'],
      ['Trash', '#/trash'],
    ]);
    // The first eight top-level collections as their icon tiles.
    expect(document.querySelectorAll('.sb-rail-tile')).toHaveLength(RAIL_COLLECTIONS);
    expect(links[5]).toEqual(['Lisbon trip', `#/c/${lib.collections[0].id}`]);
    expect(document.querySelector('.sb-rail-badge')?.textContent).toBe('2');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(onSearch).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Unfold the sidebar' }));
    expect(onExpand).toHaveBeenCalled();
    // Every icon has a tooltip.
    for (const name of ['Auctions', 'All collections', 'Trash', 'Lisbon trip']) {
      const el = screen.getByRole('link', { name });
      await act(async () => {
        fireEvent.focus(el);
      });
      expect(screen.getByRole('tooltip').textContent).toContain(name);
      await act(async () => {
        fireEvent.blur(el);
      });
    }
  });
});
