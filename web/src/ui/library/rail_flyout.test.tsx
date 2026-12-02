// @vitest-environment jsdom
// vitest:rail_flyout (2026-11-21, mockup C; R-08): the folded sidebar shows the top-level
// collections only, as icon tiles in the sidebar's order (eight at most); a parent's tile carries
// its children's count (not the Auctions badge) and opens a flyout menu on a 150 ms hover, on
// focus and ArrowRight, or on a click of the count; the menu lists the parent (in its title
// style), its children and their children, and "New subcollection"; it closes 300 ms after the
// pointer leaves, on Escape (the focus back on the tile), on a click outside and on navigation;
// every row takes dropped cards; a tile without children keeps its tooltip.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contrastRatio, normalizePageStyle } from '@/core/page/style';
import { treeLibrary } from '@/test/tree';
import { fakeApp, looksOf, Shell } from '@/ui/home/test_shell';
import { collectionLook } from '@/ui/look/identity';
import { parseRoute } from '@/ui/route';
import { FLYOUT_CLOSE_MS, FLYOUT_OPEN_MS } from './RailFlyout';
import { Rail, RAIL_COLLECTIONS } from './Sidebar';

vi.mock('@/ui/auctions/useEndingSoon', () => ({
  useEndingSoon: () => ({ count: 0, level: 'calm' }),
}));
vi.mock('@/ui/library/SyncStatus', () => ({ SyncStatus: () => null }));
vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
vi.mock('@/ui/library/drag/useCollectionDropTarget', () => ({
  useCollectionDropTarget: (id: string) => ({
    props: {
      style: {},
      'data-drop-target': 'collection',
      'data-drop-for': id,
      onDragEnter() {},
      onDragOver() {},
      onDragLeave() {},
      onDrop() {},
    },
    over: false,
    label: null,
  }),
}));

const spec = {
  collections: [
    ['Apartment', null],
    ['Bathroom', 'Apartment'],
    ['Sink', 'Bathroom'],
    ['Tap', 'Sink'],
    ['Bedroom', 'Apartment'],
    ['Office', null],
  ] as [string, string | null][],
  items: [
    ['basket', ['Apartment']],
    ['towel', ['Bathroom']],
  ] as [string, string[]][],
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
  vi.useRealTimers();
});

function renderRail(s = spec, looks?: Parameters<typeof Shell>[0]['looks']) {
  const lib = treeLibrary(s);
  const organize = { createCollection: vi.fn(async () => 'new') };
  render(
    <Shell app={fakeApp(lib.index, { organize } as never)} looks={looks ?? looksOf(lib.index)}>
      <Rail route={parseRoute('#/')} onExpand={() => {}} onSearch={() => {}} />
    </Shell>,
  );
  return { lib, organize };
}

const tile = (name: string) => screen.getByRole('link', { name });
const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const items = () =>
  [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (el) => el.querySelector('.sb-fly-name')?.textContent,
  );

describe('the rail’s collections', () => {
  it('shows top-level collections only, as tiles, in the sidebar’s order', () => {
    renderRail();
    const tiles = [...document.querySelectorAll('.sb-rail-coll')].map((a) =>
      a.getAttribute('aria-label'),
    );
    expect(tiles).toEqual(['Apartment', 'Office']);
    expect(document.querySelectorAll('.sb-rail-tile')).toHaveLength(2);
  });

  it('gives children no slot: eight top-level tiles at most', () => {
    const roots = Array.from({ length: 10 }, (_, i) => [`Root ${i}`, null] as [string, null]);
    const kids = roots.map(([r]) => [`${r} child`, r] as [string, string]);
    renderRail({ collections: [...kids, ...roots], items: [] });
    const tiles = [...document.querySelectorAll('.sb-rail-coll')].map((a) =>
      a.getAttribute('aria-label'),
    );
    expect(tiles).toHaveLength(RAIL_COLLECTIONS);
    expect(tiles.every((n) => n?.startsWith('Root ') && !n.endsWith('child'))).toBe(true);
  });

  it('marks a parent with its children’s count, not the Auctions badge', () => {
    renderRail();
    const apt = tile('Apartment');
    expect(apt.getAttribute('aria-haspopup')).toBe('menu');
    expect(apt.getAttribute('aria-expanded')).toBe('false');
    const kids = apt.querySelector('.sb-rail-kids')!;
    expect(kids.textContent).toBe('2');
    expect(kids.getAttribute('aria-hidden')).toBe('true');
    expect(apt.querySelector('.sb-rail-badge')).toBeNull();
    expect(document.getElementById(apt.getAttribute('aria-describedby')!)?.textContent).toBe(
      '2 subcollections inside',
    );
    expect(tile('Office').querySelector('.sb-rail-kids')).toBeNull();
  });

  it('opens the flyout after a 150 ms hover, and closes it 300 ms after the pointer leaves', () => {
    vi.useFakeTimers();
    renderRail();
    const apt = tile('Apartment');
    fireEvent.pointerEnter(apt, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(FLYOUT_OPEN_MS - 10));
    expect(menu()).toBeNull();
    act(() => vi.advanceTimersByTime(20));
    expect(menu()).not.toBeNull();
    expect(apt.getAttribute('aria-expanded')).toBe('true');
    // Moving onto the menu keeps it.
    fireEvent.pointerLeave(apt, { pointerType: 'mouse' });
    fireEvent.pointerEnter(menu()!, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(FLYOUT_CLOSE_MS + 50));
    expect(menu()).not.toBeNull();
    fireEvent.pointerLeave(menu()!, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(FLYOUT_CLOSE_MS - 10));
    expect(menu()).not.toBeNull();
    act(() => vi.advanceTimersByTime(20));
    expect(menu()).toBeNull();
  });

  it('does not open on a passing pointer', () => {
    vi.useFakeTimers();
    renderRail();
    const apt = tile('Apartment');
    fireEvent.pointerEnter(apt, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(80));
    fireEvent.pointerLeave(apt, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(400));
    expect(menu()).toBeNull();
  });

  it('lists the parent, its children with their children indented, and New subcollection', () => {
    const { lib } = renderRail();
    fireEvent.click(tile('Apartment').querySelector('.sb-rail-kids')!);
    const m = menu()!;
    expect(m.getAttribute('aria-label')).toBe('Apartment and its subcollections');
    // Two levels: Tap (Sink's child) is not listed.
    expect(items()).toEqual(['Apartment', 'Bathroom', 'Sink', 'Bedroom', 'New subcollection']);
    const rows = [...m.querySelectorAll<HTMLAnchorElement>('a[role="menuitem"]')];
    expect(rows.map((a) => a.getAttribute('href'))).toEqual(
      ['Apartment', 'Bathroom', 'Sink', 'Bedroom'].map((n) => `#/c/${lib.refs.id(n)}`),
    );
    expect(rows.map((a) => a.getAttribute('data-depth'))).toEqual([null, '1', '2', '1']);
    // The parent's row: its tile and count; each child its bare glyph and count.
    expect(rows[0].querySelector('.ci-tile')?.getAttribute('data-variant')).toBe('tile');
    expect(rows[1].querySelector('.ci-tile')?.getAttribute('data-variant')).toBe('glyph');
    expect(rows[0].querySelector('.sb-fly-count')?.textContent).toBe('2');
    expect(rows[1].querySelector('.sb-fly-count')?.textContent).toBe('1');
    // Every row takes dropped cards, for its own collection.
    expect(rows.map((a) => a.getAttribute('data-drop-for'))).toEqual(
      ['Apartment', 'Bathroom', 'Sink', 'Bedroom'].map((n) => lib.refs.id(n)),
    );
    expect(m.querySelectorAll('[role="separator"]')).toHaveLength(2);
    // It is on the body, not in the rail (whose items it would otherwise drop into).
    expect(m.closest('nav')).toBeNull();
  });

  it('opens on focus and ArrowRight, moves with the arrows, and Escape gives the tile back', () => {
    renderRail();
    const apt = tile('Apartment');
    apt.focus();
    fireEvent.keyDown(apt, { key: 'ArrowRight' });
    const m = menu()!;
    expect(document.activeElement?.textContent).toContain('Apartment');
    fireEvent.keyDown(m, { key: 'ArrowDown' });
    expect(document.activeElement?.querySelector('.sb-fly-name')?.textContent).toBe('Bathroom');
    fireEvent.keyDown(m, { key: 'End' });
    expect(document.activeElement?.textContent).toBe('New subcollection');
    fireEvent.keyDown(m, { key: 'ArrowDown' });
    expect(document.activeElement?.querySelector('.sb-fly-name')?.textContent).toBe('Apartment');
    fireEvent.keyDown(m, { key: 'Escape' });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(apt);
  });

  it('closes on a click outside and on navigation', () => {
    renderRail();
    const apt = tile('Apartment');
    fireEvent.keyDown(apt, { key: 'ArrowRight' });
    expect(menu()).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(menu()).toBeNull();
    fireEvent.keyDown(apt, { key: 'ArrowRight' });
    expect(menu()).not.toBeNull();
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(menu()).toBeNull();
  });

  it('opens New subcollection’s dialog for the parent', async () => {
    const { organize, lib } = renderRail();
    fireEvent.keyDown(tile('Apartment'), { key: 'ArrowRight' });
    fireEvent.click(within(menu()!).getByText('New subcollection'));
    expect(menu()).toBeNull();
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('New subcollection in Apartment');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Closet' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    });
    expect(organize.createCollection).toHaveBeenCalledWith('Closet', lib.refs.id('Apartment'));
  });

  it('keeps the tooltip on a tile without children, and none on a parent’s', async () => {
    renderRail();
    await act(async () => {
      fireEvent.focus(tile('Office'));
    });
    expect(screen.getByRole('tooltip').textContent).toContain('Office');
    await act(async () => {
      fireEvent.blur(tile('Office'));
      fireEvent.focus(tile('Apartment'));
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('draws the parent’s row in its title style', () => {
    const lib = treeLibrary(spec);
    const looks = looksOf(lib.index);
    const id = lib.refs.id('Apartment');
    looks.set(
      id,
      collectionLook(
        {
          id,
          name: 'Apartment',
          style: normalizePageStyle({
            title_style: { font: 'jetbrains-mono', case: 'upper', weight: 700, color: '#13917e' },
          }),
        },
        'light',
      ),
    );
    cleanup();
    renderRail(spec, looks);
    fireEvent.keyDown(tile('Apartment'), { key: 'ArrowRight' });
    const title = menu()!.querySelector<HTMLElement>('.sb-fly-title')!;
    expect(title.style.textTransform).toBe('uppercase');
    expect(title.style.fontWeight).toBe('700');
    expect(title.style.fontFamily).toContain('JetBrains Mono');
    // 16.5 px is small text: the colour is made to read at 4.5:1 on the panel's --surface.
    expect(contrastRatio(hexOf(title.style.color), '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('measures the first row against the panel’s live surface (Studio), not a fixed dark', () => {
    const root = document.documentElement;
    root.dataset.theme = 'dark';
    root.style.setProperty('--surface', '#30353d');
    try {
      const lib = treeLibrary(spec);
      const looks = looksOf(lib.index);
      const id = lib.refs.id('Apartment');
      // Reads at 3:1 on the default dark surface (#1d1f22), short of it on Studio's.
      const color = '#5a6b8c';
      expect(contrastRatio(color, '#1d1f22')).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(color, '#30353d')).toBeLessThan(3);
      looks.set(
        id,
        collectionLook(
          { id, name: 'Apartment', style: normalizePageStyle({ title_style: { color } }) },
          'dark',
        ),
      );
      cleanup();
      renderRail(spec, looks);
      fireEvent.keyDown(tile('Apartment'), { key: 'ArrowRight' });
      const title = menu()!.querySelector<HTMLElement>('.sb-fly-title')!;
      expect(contrastRatio(hexOf(title.style.color), '#30353d')).toBeGreaterThanOrEqual(4.5);
    } finally {
      delete root.dataset.theme;
      root.style.removeProperty('--surface');
    }
  });
});

function hexOf(rgb: string): string {
  const n = rgb.match(/\d+/g)!.map(Number);
  return `#${n.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
