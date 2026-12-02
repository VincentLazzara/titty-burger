// @vitest-environment jsdom
// vitest:card_hover (WP-10.13, ADR-0013 §4): the hover bar of a card. Its actions (open the
// source, favorite, add to collection, the "•••" menu) act on the card's own item and never
// select or open the card; on touch screens the bar shows without hover. Also the price tag of a
// listing nobody has checked yet (WP-10.11 review finding): shown dimmed, never as fresh.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { Card } from './Card';
import { PinsContext } from './organize/pins';
import { UiContext, type UiState } from './ui-state';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
const teardown: (() => void)[] = [];
const onTeardown = (fn: () => void) => teardown.push(fn);
afterEach(() => {
  for (const fn of teardown.splice(0)) fn();
  cleanup();
  vi.unstubAllGlobals();
});

const kitchen = { id: 'col-kitchen', name: 'Kitchen', parent_id: null } as Row;
const hall = { id: 'col-hall', name: 'Hall', parent_id: null } as Row;

function setup(
  fields: Partial<Row> = {},
  auction?: Row,
  assets: Row[] = [],
  pins = false,
  width = 260,
) {
  const item = {
    id: 'item-1',
    type: 'bookmark',
    title: 'Bleep',
    source_url: 'https://bleep.is/rooms',
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
    ...fields,
  } as Row;
  const organize = {
    setFavorite: vi.fn(() => Promise.resolve()),
    updateCollections: vi.fn(() => Promise.resolve()),
    pin: vi.fn(() => Promise.resolve()),
    unpin: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    moveToTrash: vi.fn(() => Promise.resolve()),
    restoreFromTrash: vi.fn(() => Promise.resolve()),
    purge: vi.fn(() => Promise.resolve()),
  };
  const app = {
    library: {
      assets: new Map([[String(fields.id ?? 'item-1'), assets]]),
      products: new Map(),
      auctions: new Map(auction ? [[auction.item_id as string, auction]] : []),
      index: {
        collections: [kitchen, hall],
        memberships: new Map([[item.id, new Set([hall.id])]]),
      },
    },
    organize,
    notify: vi.fn(),
    prefs: { collections: {} },
  } as unknown as AppState;
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  const card = { onPointer: vi.fn(), onOpen: vi.fn(), onActivate: vi.fn() };
  render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <PinsContext.Provider value={pins}>
            <Card item={item} width={width} height={300} selected={false} {...card} />
          </PinsContext.Provider>
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  const bar = screen.getByRole('toolbar');
  const host = document.querySelector<HTMLElement>('[data-item]')!;
  return { item, organize, ui, card, bar, host };
}

/** A full press: down, up, click, as a pointer makes it. */
function press(el: Element) {
  fireEvent.pointerDown(el, { button: 0 });
  fireEvent.mouseDown(el, { button: 0 });
  fireEvent.pointerUp(el, { button: 0 });
  fireEvent.mouseUp(el, { button: 0 });
  fireEvent.click(el, { button: 0 });
}

function untouched(card: ReturnType<typeof setup>['card']) {
  expect(card.onPointer).not.toHaveBeenCalled();
  expect(card.onActivate).not.toHaveBeenCalled();
  expect(card.onOpen).not.toHaveBeenCalled();
}

async function openMenu(trigger: Element) {
  await act(async () => {
    fireEvent.keyDown(trigger, { key: 'Enter' });
  });
  return screen.findByRole('menu');
}

describe('card hover bar', () => {
  it('is opaque, with no backdrop blur (round 3, V1c)', () => {
    const { bar } = setup();
    expect(bar.className).toMatch(/(^|\s)bg-surface(\s|$)/);
    expect(bar.className).not.toMatch(/backdrop|bg-surface\//);
  });

  it('on a narrow card holds the buttons that fit; "•••" takes the rest (round 3, V1a)', async () => {
    const { bar } = setup({}, undefined, [], false, 120);
    // 120 px: the 104 px between its 8 px insets hold three 28 px buttons: ⓘ, Favorite, "•••".
    const buttons = [...bar.querySelectorAll('[data-action]')].map((b) =>
      b.getAttribute('data-action'),
    );
    expect(buttons).toEqual(['info', 'favorite', 'more']);
    expect(within(bar).queryByRole('link', { name: 'Open the source' })).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Favorite' })).toBeTruthy();
    expect(within(bar).queryByRole('button', { name: 'Add to collection' })).toBeNull();
    const menu = await openMenu(within(bar).getByRole('button', { name: 'More' }));
    expect(within(menu).getByRole('menuitem', { name: /Open the source/ })).toBeTruthy();
    expect(within(menu).getByRole('menuitem', { name: /Add to collection/ })).toBeTruthy();
    expect(within(menu).queryByRole('menuitem', { name: 'Favorite' })).toBeNull();
  });

  it('a held finger shows the bar and the select circle; the lift opens nothing (H4)', () => {
    vi.useFakeTimers();
    onTeardown(() => vi.useRealTimers());
    const { host, card } = setup();
    fireEvent.pointerDown(host, { pointerType: 'touch', clientX: 50, clientY: 50 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(host.hasAttribute('data-held')).toBe(true);
    fireEvent.pointerUp(host, { pointerType: 'touch' });
    fireEvent.click(host, { button: 0 });
    expect(card.onActivate).not.toHaveBeenCalled();
    // A tap opens the item; a press elsewhere lets the controls go.
    fireEvent.pointerDown(host, { pointerType: 'touch', clientX: 50, clientY: 50 });
    fireEvent.pointerUp(host, { pointerType: 'touch' });
    fireEvent.click(host, { button: 0 });
    expect(card.onActivate).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(document.body, { pointerType: 'touch' });
    expect(host.hasAttribute('data-held')).toBe(false);
    // A finger that moves is a scroll, not a hold; a mouse never holds.
    fireEvent.pointerDown(host, { pointerType: 'touch', clientX: 50, clientY: 50 });
    fireEvent.pointerMove(host, { pointerType: 'touch', clientX: 50, clientY: 80 });
    fireEvent.pointerDown(host, { pointerType: 'mouse', clientX: 50, clientY: 50 });
    act(() => {
      vi.advanceTimersByTime(800);
    });
    expect(host.hasAttribute('data-held')).toBe(false);
  });

  it('opens the source in a new tab without a way back to this page', () => {
    const { bar, card } = setup();
    const link = within(bar).getByRole('link', { name: 'Open the source' });
    expect(link.getAttribute('href')).toBe('https://bleep.is/rooms');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    press(link);
    fireEvent.doubleClick(link);
    untouched(card);
  });

  it('has no source button for an item without a source', () => {
    const { bar } = setup({ type: 'note', source_url: null, body_md: 'Milk' });
    expect(within(bar).queryByRole('link')).toBeNull();
  });

  it('favorites the card’s item only, and never selects or opens it', () => {
    const { bar, card, organize } = setup();
    const heart = within(bar).getByRole('button', { name: 'Favorite' });
    press(heart);
    fireEvent.doubleClick(heart);
    expect(organize.setFavorite).toHaveBeenCalledWith(true, ['item-1']);
    untouched(card);
  });

  it('unfavorites a favorite', () => {
    const { bar, organize } = setup({ favorite: true });
    const heart = within(bar).getByRole('button', { name: 'Unfavorite' });
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    press(heart);
    expect(organize.setFavorite).toHaveBeenCalledWith(false, ['item-1']);
  });

  it('adds to a collection and takes out of one, with the item’s collections checked', async () => {
    const { bar, card, organize } = setup();
    const menu = await openMenu(within(bar).getByRole('button', { name: 'Add to collection' }));
    const kitchenItem = within(menu).getByRole('menuitemcheckbox', { name: 'Kitchen' });
    const hallItem = within(menu).getByRole('menuitemcheckbox', { name: 'Hall' });
    expect(kitchenItem.getAttribute('aria-checked')).toBe('false');
    expect(hallItem.getAttribute('aria-checked')).toBe('true');
    press(kitchenItem);
    expect(organize.updateCollections).toHaveBeenCalledWith('item-1', [kitchen.id], []);
    press(hallItem);
    expect(organize.updateCollections).toHaveBeenCalledWith('item-1', [], [hall.id]);
    untouched(card);
  });

  it('offers the item menu’s actions under "•••"', async () => {
    const { bar, card, organize, ui } = setup();
    let menu = await openMenu(within(bar).getByRole('button', { name: 'More' }));
    // No Pin in the feed (WP-10.37): Favorite does that job there.
    expect(within(menu).queryByRole('menuitem', { name: 'Pin' })).toBeNull();
    press(within(menu).getByRole('menuitem', { name: 'Move to Trash' }));
    expect(organize.moveToTrash).toHaveBeenCalledWith(['item-1']);
    menu = await openMenu(within(bar).getByRole('button', { name: 'More' }));
    press(within(menu).getByRole('menuitem', { name: 'Open' }));
    expect(ui.openItem).toHaveBeenCalledWith('item-1');
    untouched(card);
  });

  it('offers Pin only inside a collection page, and marks a pin only there (WP-10.37)', async () => {
    const { bar, organize } = setup({}, undefined, [], true);
    const menu = await openMenu(within(bar).getByRole('button', { name: 'More' }));
    press(within(menu).getByRole('menuitem', { name: 'Pin' }));
    expect(organize.pin).toHaveBeenCalledWith(['item-1']);
    cleanup();
    setup({ pin_key: 'a0' });
    expect(document.querySelector('[data-mark="pin"]')).toBeNull();
    cleanup();
    setup({ pin_key: 'a0' }, undefined, [], true);
    expect(document.querySelector('[data-mark="pin"]')).not.toBeNull();
  });

  it('offers Restore and Delete now for an item in Trash', async () => {
    const { bar, organize } = setup({ deleted_at: '2026-11-01T00:00:00Z' });
    expect(within(bar).queryByRole('button', { name: 'Favorite' })).toBeNull();
    const menu = await openMenu(within(bar).getByRole('button', { name: 'More' }));
    press(within(menu).getByRole('menuitem', { name: 'Restore' }));
    expect(organize.restoreFromTrash).toHaveBeenCalledWith(['item-1']);
  });

  it('mounts its menus and tooltips only once its card is pointed at or focused (review 2026-11-08)', async () => {
    const { bar } = setup();
    const host = bar.closest('.card-host')!;
    // Radix marks what it mounts with data-state; a bar nobody went near has none of it.
    const mounted = () => bar.querySelectorAll('[data-state]').length;
    expect(mounted()).toBe(0);
    expect(within(bar).getByRole('button', { name: 'More' }).getAttribute('aria-haspopup')).toBe(
      'menu',
    );
    // A touch on the card mounts nothing (it could swap the button under the finger), nor does
    // the focus a tap gives a button.
    fireEvent.pointerOver(host, { pointerType: 'touch' });
    const tapped = within(bar).getByRole('button', { name: 'Favorite' });
    await act(async () => {
      fireEvent.pointerDown(tapped, { button: 0, pointerType: 'touch' });
      tapped.focus();
    });
    expect(mounted()).toBe(0);
    tapped.blur();
    await act(async () => {
      fireEvent.pointerOver(host, { pointerType: 'mouse' });
    });
    expect(mounted()).toBeGreaterThan(0);
    // Keyboard focus on the bar's button mounts them too, and the focus stays on that button.
    cleanup();
    const second = setup();
    const heart = within(second.bar).getByRole('button', { name: 'Favorite' });
    await act(async () => {
      heart.focus();
    });
    expect(second.bar.querySelectorAll('[data-state]').length).toBeGreaterThan(0);
    expect(document.activeElement?.getAttribute('data-action')).toBe('favorite');
  });

  it('opens "•••" from a touch on a bar nobody pointed at yet', async () => {
    const { bar } = setup();
    await act(async () => {
      fireEvent.pointerDown(within(bar).getByRole('button', { name: 'More' }), {
        button: 0,
        pointerType: 'touch',
      });
    });
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  it('stays up while its own menu is open, the pointer gone to the menu', async () => {
    const { bar } = setup();
    const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
    // The rule that shows the bar: its selectors that hold it up for an open menu.
    const shown = /([^{}]+)\{\s*opacity: 1;\s*transform: none;\s*pointer-events: auto;\s*\}/.exec(
      css,
    )![1];
    const forMenu = shown
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x.startsWith('.card-bar:has') && !x.includes('focus'));
    expect(forMenu.length).toBeGreaterThan(0);
    const holds = () => forMenu.some((x) => bar.matches(x));
    expect(holds()).toBe(false);
    for (const name of ['More', 'Add to collection']) {
      await openMenu(within(bar).getByRole('button', { name }));
      // The bar mounts its menus on first use: the trigger is the one there now.
      const trigger = within(bar).getByRole('button', { name });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(holds()).toBe(true);
      await act(async () => {
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      });
      expect(holds()).toBe(false);
    }
  });

  it('passes a right-click to its card, so the menu acts on that card', () => {
    const { bar, card } = setup();
    const heart = within(bar).getByRole('button', { name: 'Favorite' });
    // Past the card, as the grid's context menu (an ancestor) hears it.
    const menus = vi.fn();
    document.addEventListener('contextmenu', menus);
    onTeardown(() => document.removeEventListener('contextmenu', menus));
    fireEvent.pointerDown(heart, { button: 2 });
    fireEvent.mouseDown(heart, { button: 2 });
    fireEvent.contextMenu(heart, { button: 2 });
    expect(card.onPointer).toHaveBeenCalledTimes(1);
    expect(card.onPointer.mock.calls[0][0]).toMatchObject({ button: 2 });
    expect(menus).toHaveBeenCalledTimes(1);
    // Windows opens the menu after the button comes up.
    fireEvent.pointerDown(heart, { button: 2 });
    fireEvent.mouseDown(heart, { button: 2 });
    fireEvent.pointerUp(heart, { button: 2 });
    fireEvent.mouseUp(heart, { button: 2 });
    fireEvent.contextMenu(heart, { button: 2 });
    expect(menus).toHaveBeenCalledTimes(2);
    card.onPointer.mockClear();
    // A left press still keeps to the bar.
    fireEvent.mouseDown(heart, { button: 0 });
    expect(card.onPointer).not.toHaveBeenCalled();
  });

  it('opens no menu for another selection on a long press, a Ctrl-click or the menu key', () => {
    const { bar, card } = setup();
    const heart = within(bar).getByRole('button', { name: 'Favorite' });
    const menus = vi.fn();
    document.addEventListener('contextmenu', menus);
    onTeardown(() => document.removeEventListener('contextmenu', menus));
    // A long press on a touch screen, or a Ctrl-click: a primary press, then the menu.
    fireEvent.pointerDown(heart, { button: 0, pointerType: 'touch' });
    expect(fireEvent.contextMenu(heart)).toBe(false);
    // The menu key on a focused button: no press at all.
    fireEvent.pointerUp(heart, { button: 0 });
    expect(fireEvent.contextMenu(heart)).toBe(false);
    expect(menus).not.toHaveBeenCalled();
    expect(card.onPointer).not.toHaveBeenCalled();
  });

  it('opens no menu from the menu key after an earlier right-click on the bar', () => {
    const { bar } = setup();
    const heart = within(bar).getByRole('button', { name: 'Favorite' });
    const menus = vi.fn();
    document.addEventListener('contextmenu', menus);
    onTeardown(() => document.removeEventListener('contextmenu', menus));
    // A right-click on this bar (Windows order: the menu after the button comes up).
    fireEvent.pointerDown(heart, { button: 2 });
    fireEvent.mouseDown(heart, { button: 2 });
    fireEvent.pointerUp(heart, { button: 2 });
    fireEvent.mouseUp(heart, { button: 2 });
    fireEvent.contextMenu(heart, { button: 2 });
    expect(menus).toHaveBeenCalledTimes(1);
    // Later, with another card selected, the menu key on a focused bar button: no press.
    expect(fireEvent.contextMenu(heart)).toBe(false);
    expect(menus).toHaveBeenCalledTimes(1);
    // A right press the browser kept to itself (no menu after it), then the menu key.
    fireEvent.pointerDown(heart, { button: 2 });
    fireEvent.mouseDown(heart, { button: 2 });
    fireEvent.pointerUp(heart, { button: 2 });
    fireEvent.mouseUp(heart, { button: 2 });
    fireEvent.keyDown(heart, { key: 'ContextMenu' });
    expect(fireEvent.contextMenu(heart)).toBe(false);
    fireEvent.pointerDown(heart, { button: 2 });
    fireEvent.mouseDown(heart, { button: 2 });
    fireEvent.keyDown(heart, { key: 'F10', shiftKey: true });
    expect(fireEvent.contextMenu(heart)).toBe(false);
    expect(menus).toHaveBeenCalledTimes(1);
  });

  it('is always in the card; on a touch screen it shows for a held or selected card only', () => {
    const { bar } = setup();
    expect(bar.classList.contains('card-bar')).toBe(true);
    const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
    // H4 (round 3): never on every card at rest; a held finger or a selection shows it.
    expect(css).not.toMatch(/@media \(hover: none\) \{\s*\.card-bar \{/);
    const touch =
      /@media \(hover: none\) \{\s*\.card-host:is\(\[data-held\], \[aria-selected='true'\]\) \.card-bar \{([^}]*)\}/.exec(
        css,
      )?.[1] ?? '';
    expect(touch).toMatch(/opacity: 1/);
    expect(touch).toMatch(/pointer-events: auto/);
    expect(touch).toMatch(/transform: none/);
  });
});

describe('polaroid cards', () => {
  afterEach(() => {
    delete document.documentElement.dataset.cards;
  });

  it('give a picture its matte, and leave a web page card its own measured inset', () => {
    document.documentElement.dataset.cards = 'polaroid';
    setup({ id: 'item-2', type: 'image', title: 'Lamp' });
    const picture = document.querySelector('[data-item="item-2"] .card-frame')!;
    expect(picture.classList.contains('card-matte')).toBe(true);
    cleanup();
    setup({ source_description: 'A long description of the page that runs to two lines.' });
    const page = document.querySelector('[data-item="item-1"] .card-frame')!;
    // linkLayout measures the face without a matte; a matte would cut its last line.
    expect(page.classList.contains('card-matte')).toBe(false);
    expect(page.className).not.toMatch(/polaroid/);
    const css = readFileSync(join(import.meta.dirname, '../../styles.css'), 'utf8');
    expect(css).toMatch(/:root\[data-cards='polaroid'\] \.card-matte \{[^}]*padding/);
  });
});

describe('listing price tag', () => {
  const lot = { id: 'item-1', type: 'auction', title: 'Brass lamp', source_url: null };
  const auction = (fields: Partial<Row>) =>
    ({ id: 'auction-1', item_id: 'item-1', currency: 'USD', ...fields }) as Row;
  const tag = () => document.querySelector<HTMLElement>('[data-price]')!;

  it('dims a value nobody has checked, with no "as of" text', () => {
    setup(lot, auction({ observed_current_bid: 40, last_refreshed_at: null, observed_at: null }));
    expect(tag().dataset.price).toBe('unchecked');
    expect(tag().className).toMatch(/text-muted/);
    expect(tag().className).toMatch(/opacity-/);
    expect(tag().textContent).toBe('$40');
  });

  it('shows a value checked just now plainly', () => {
    const now = new Date().toISOString();
    setup(lot, auction({ observed_current_bid: 40, last_refreshed_at: now }));
    expect(tag().dataset.price).toBe('fresh');
    expect(tag().className).not.toMatch(/text-muted|opacity-/);
  });

  it('marks a value seen long ago as out of date', () => {
    setup(lot, auction({ observed_current_bid: 40, last_refreshed_at: '2020-01-01T00:00:00Z' }));
    expect(tag().dataset.price).toBe('stale');
  });
});
