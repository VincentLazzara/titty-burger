// @vitest-environment jsdom
// vitest:auctions_view (WP-10.26, WP-10.37; R-34 to R-37, audit #42 to #47): Auctions is in priority
// order, always: ranked lots by tier with their max bid in a fixed column, then the lots not ranked
// by end time in "Ending soon" and "Later", the ended ones last and folded, with "Final bid" and no
// tiers. The List layout is the table (lots move within a tier, the columns stay put); Grid,
// Masonry and Justified show each section as cards. A right-click on a lot opens the library's
// item menu with the lot's quick actions.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { DEFAULT_DISPLAY, DEFAULT_PREFS } from '@/prefs/prefs';
import { AuctionsView } from './AuctionsView';

const NOW = new Date(2026, 10, 8, 10, 0, 0).getTime();
const M = 60_000;
const H = 60 * M;
const D = 24 * H;

const setTier = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve());
vi.mock('@/ui/content/TierPicker', async (load) => ({
  ...(await load<typeof import('@/ui/content/TierPicker')>()),
  usePlanEditor: () => ({ setTier, setMaxBid: vi.fn(() => Promise.resolve()) }),
}));
vi.mock('@/ui/library/media', () => ({ AssetImage: () => null, cardAsset: () => null }));
vi.mock('@/data/stacks', () => ({ useStacker: () => ({}) }));
// The cards' layouts: which lots each section hands its grid, in what mode.
vi.mock('@/ui/library/Masonry', () => ({
  PlacedGrid: ({ entries, mode }: { entries: { item: Row }[]; mode: string }) => (
    <div data-grid={mode}>
      {entries.map((e) => (
        <div key={e.item.id} data-item={e.item.id} />
      ))}
    </div>
  ),
}));

let rows: Record<string, Row[]> = {};
vi.mock('./data', () => ({ useEntityRows: (entity: string) => rows[entity] ?? [] }));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setTier.mockClear();
  rows = {};
});

function lot(id: string, title: string, fields: Record<string, unknown>, item: Partial<Row> = {}) {
  return {
    item: {
      id,
      type: 'auction',
      title,
      source_url: `https://bid.example.com/lot/${id}`,
      deleted_at: null,
      purged_at: null,
      ...item,
    } as Row,
    auction: {
      id,
      currency: 'USD',
      observed_status: 'open',
      observed_at: new Date(NOW - 10 * M).toISOString(),
      user_overrides: null,
      ...fields,
    } as unknown as Row,
  };
}

const at = (ms: number) => new Date(NOW + ms).toISOString();
const LOTS = [
  lot('a', 'Brass lamp', { observed_ends_at: at(30 * M), observed_current_bid: 12 }),
  lot('b', 'Oak chair', { observed_ends_at: at(5 * H), observed_current_bid: 30 }),
  lot('c', 'Desk clock', { observed_ends_at: at(3 * D), observed_current_bid: 8 }),
  lot('d', 'Wool rug', {
    observed_ends_at: at(-D),
    observed_status: 'closed',
    observed_current_bid: 40,
  }),
  lot('e', 'Toolbox', { observed_current_bid: 5 }),
  lot(
    'f',
    'Gone lot',
    { observed_ends_at: at(2 * H) },
    { deleted_at: new Date(NOW).toISOString() },
  ),
];

function view(entries: Row[] = [], layout: string = 'list') {
  rows = { plan_entries: entries };
  const items = LOTS.map((l) => l.item);
  const prefs = { ...DEFAULT_PREFS, display: { auctions: { ...DEFAULT_DISPLAY, layout } } };
  const organize = {
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
  };
  const app = {
    account: {},
    notify: vi.fn(),
    organize,
    prefs,
    setDisplay: vi.fn(),
    library: {
      index: { items, byId: new Map(items.map((i) => [i.id, i])), collections: [] },
      auctions: new Map(LOTS.map((l) => [l.item.id, l.auction])),
      products: new Map(),
      assets: new Map(),
      stacks: { stackOf: () => null },
    },
  } as unknown as AppState;
  const ui = { openItem: vi.fn() } as unknown as UiState;
  const result = render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui}>
        <TipProvider>
          <AuctionsView scroller={{ current: null }} />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return { ...result, ui, app, organize };
}

const lotIds = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('[data-lot]')].map((r) => r.dataset.lot);

function entry(id: string, item: string, tier: string, key: string, extra: Partial<Row> = {}) {
  return {
    id,
    item_id: item,
    target_kind: 'item',
    tier,
    sort_key: key,
    deleted_at: null,
    ...extra,
  } as Row;
}

describe('Auctions, by priority (WP-10.37)', () => {
  const entries = () => [
    entry('e-c', 'c', 'A', 'a'),
    // A trashed lot's entry sits between the two the view shows.
    entry('e-f', 'f', 'A', 'am'),
    entry('e-b', 'b', 'A', 'b'),
    entry('e-a', 'a', 'S', 'a', { max_bid: 100, currency: 'USD' }),
  ];
  const sectionsOf = (el: HTMLElement) => [
    ...el.querySelectorAll<HTMLElement>('section[data-section]'),
  ];

  it('says how many lots are open and how many end today, with no view switch', () => {
    const { container, queryByRole } = view();
    expect(container.querySelector('h1')?.textContent).toBe('Auctions');
    expect(container.textContent).toContain('4 open · 2 end today');
    expect(queryByRole('radio', { name: 'All lots' })).toBeNull();
    expect(queryByRole('radio', { name: 'Priority' })).toBeNull();
  });

  it('shows the tiers first, then the lots not ranked by when they end, then the ended', () => {
    const { container } = view(entries());
    const sections = sectionsOf(container);
    expect(sections.map((s) => s.dataset.section)).toEqual(['tier-S', 'tier-A', 'later', 'ended']);
    expect(lotIds(sections[0])).toEqual(['a']);
    expect(lotIds(sections[1])).toEqual(['c', 'b']);
    expect(lotIds(sections[2])).toEqual(['e']);
    expect(sections[0].textContent).toContain('Max total $100');
    // One head over the table, on its first section.
    expect(container.querySelectorAll('.lots-head')).toHaveLength(1);
    expect(sections[0].querySelector('.lots-head')).not.toBeNull();
  });

  it('keeps Ending soon and Later for lots not ranked, never the trashed lot', () => {
    const { container } = view();
    const sections = sectionsOf(container);
    expect(sections.map((s) => s.dataset.section)).toEqual(['soon', 'later', 'ended']);
    expect(lotIds(sections[0])).toEqual(['a', 'b']);
    // No end time goes after every known one.
    expect(lotIds(sections[1])).toEqual(['c', 'e']);
    expect(within(sections[0]).getByRole('heading').textContent).toContain('Ending soon');
    expect(container.querySelector('[data-lot="f"]')).toBeNull();
    expect(container.textContent).toContain('Nothing ranked yet');
  });

  it('shows the house as a row label, never as a group heading', () => {
    LOTS[0].auction.house = 'Enlisted Auctions';
    LOTS[0].auction.house_color = '#be1e2e';
    const { container } = view();
    const headings = [...container.querySelectorAll('h2, h3')].map((h) => h.textContent);
    expect(headings.join(' ')).not.toContain('Enlisted Auctions');
    expect(container.querySelector('[data-lot="a"] [data-house]')?.textContent).toBe(
      'Enlisted Auctions',
    );
    delete LOTS[0].auction.house;
    delete LOTS[0].auction.house_color;
  });

  it('marks each row with its urgency', () => {
    const { container } = view();
    const level = (id: string) =>
      container.querySelector<HTMLElement>(`[data-lot="${id}"]`)?.dataset.urgency;
    expect(level('a')).toBe('hour');
    expect(level('b')).toBe('day');
    expect(level('c')).toBe('calm');
    expect(level('e')).toBe('unknown');
  });

  it('folds the ended lots; open, they say Final bid and offer no tiers', () => {
    const { container, getByRole } = view();
    const ended = container.querySelector<HTMLElement>('section[data-section="ended"]')!;
    expect(lotIds(ended)).toEqual([]);
    const toggle = within(ended).getByRole('button', { expanded: false });
    fireEvent.click(toggle);
    expect(lotIds(ended)).toEqual(['d']);
    const row = ended.querySelector<HTMLElement>('[data-lot="d"]')!;
    expect(row.textContent).toContain('Final bid');
    expect(row.textContent).toContain('$40');
    expect(within(row).queryByRole('group', { name: 'Priority' })).toBeNull();
    const open = container.querySelector<HTMLElement>('[data-lot="a"]')!;
    expect(within(open).getByRole('group', { name: 'Priority' })).toBeTruthy();
    expect(getByRole('button', { expanded: true })).toBe(toggle);
  });

  it('opens a lot from its row', () => {
    const { container, ui } = view();
    fireEvent.click(container.querySelector('[data-lot="b"]')!);
    expect(ui.openItem).toHaveBeenCalledWith('b');
  });

  it('moves a lot among the entries it shows', () => {
    const { container } = view(entries());
    const row = container.querySelector<HTMLElement>('[data-lot="b"]')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Move up' }));
    expect(setTier).toHaveBeenCalledWith('b', 'A', { index: 0, order: ['e-c', 'e-b'] });
  });

  it('keeps every open row on the same columns, ranked or not', () => {
    const { container } = view(entries());
    const all = [...container.querySelectorAll<HTMLElement>('[data-lot]')];
    expect(all.length).toBe(4);
    for (const row of all) {
      expect(row.dataset.view).toBe('priority');
      expect([...row.children].map((c) => (c as HTMLElement).dataset.col).filter(Boolean)).toEqual([
        'thumb',
        'title',
        'price',
        'max',
        'ends',
        'tiers',
      ]);
    }
  });
});

describe('Auctions in the library’s layouts (WP-10.37)', () => {
  it.each(['grid', 'masonry', 'justified'])('shows each section as %s cards', (layout) => {
    const { container } = view([entry('e-a', 'a', 'S', 'a')], layout);
    const sections = [...container.querySelectorAll<HTMLElement>('section[data-section]')];
    expect(sections.map((s) => s.dataset.section)).toEqual(['tier-S', 'soon', 'later', 'ended']);
    const cards = (s: HTMLElement) =>
      [...s.querySelectorAll<HTMLElement>('[data-item]')].map((c) => c.dataset.item);
    expect(cards(sections[0])).toEqual(['a']);
    expect(cards(sections[1])).toEqual(['b']);
    expect(cards(sections[2])).toEqual(['c', 'e']);
    expect(sections[0].querySelector('[data-grid]')?.getAttribute('data-grid')).toBe(layout);
    expect(container.querySelector('[data-lot]')).toBeNull();
    expect(container.querySelector('.lots-head')).toBeNull();
  });

  it('opens the library’s menu on a lot, with its quick actions, and trashes with Undo', async () => {
    const { container, organize, app } = view([], 'grid');
    const card = container.querySelector<HTMLElement>('[data-item="b"]')!;
    fireEvent.pointerDown(card, { button: 2, pointerType: 'mouse' });
    fireEvent.contextMenu(card);
    const menu = await screen.findByRole('menu');
    const names = within(menu)
      .getAllByRole('menuitem')
      .map((m) => m.textContent?.replace(/[↵⌫]$/, '').trim());
    expect(names).toEqual(
      expect.arrayContaining(['Open', 'Open the listing', 'Set priority', 'Move to Trash']),
    );
    expect(names.some((n) => n?.startsWith('Pin'))).toBe(false);
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: /Move to Trash/ }));
    });
    expect(organize.moveToTrash).toHaveBeenCalledWith(['b']);
    const notify = app.notify as unknown as ReturnType<typeof vi.fn>;
    const [, opts] = notify.mock.calls[0] as [string, { action: { label: string; run(): void } }];
    expect(opts.action.label).toBe('Undo');
  });

  it('keeps the browser’s menu off the page’s own words', () => {
    const { container } = view([], 'grid');
    const title = container.querySelector('h1')!;
    fireEvent.pointerDown(title, { button: 2, pointerType: 'mouse' });
    fireEvent.pointerUp(title, { button: 2, pointerType: 'mouse' });
    expect(fireEvent.contextMenu(title)).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
