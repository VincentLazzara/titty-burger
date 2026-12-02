// @vitest-environment jsdom
// vitest:shortcuts (WP-10.9, WP-10.15): the grid's keys on window act only for the cards. A key
// another control used (defaultPrevented) or one pressed on a page control (a radio group, a
// slider, tabs, a toolbar, the inspector, a whiteboard) is that control's; Enter and Space on a
// button press it; Delete and Backspace trash the selection only from a card or the grid.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { useShortcuts, type ShortcutOptions } from './shortcuts';

afterEach(cleanup);

const ITEM = { id: 'i1', favorite: false, archived: false, pin_key: null } as unknown as Row;

function Harness({ options }: { options: ShortcutOptions }) {
  useShortcuts(options);
  return (
    <div>
      <div role="listbox" aria-label="Grid" tabIndex={-1}>
        <div role="option" aria-selected data-item="i1" tabIndex={-1}>
          Card
          <button type="button">Select</button>
        </div>
      </div>
      <button type="button">New row</button>
      <div role="radiogroup" aria-label="Layout">
        <button type="button" role="radio" aria-checked>
          Grid
        </button>
      </div>
      <div role="group" aria-label="Rest layout">
        <button type="button" role="radio" aria-checked>
          Masonry
        </button>
      </div>
      <span role="slider" aria-label="Size" aria-valuenow={2} tabIndex={0} />
      <div role="tablist" aria-label="Tabs">
        <button type="button" role="tab" aria-selected>
          Overview
        </button>
      </div>
      <div role="toolbar" aria-label="Row tools">
        <button type="button">Captions</button>
      </div>
      <div data-inspector-panel="">
        <button type="button">Swatch</button>
      </div>
      <div data-board="" tabIndex={-1}>
        Board
      </div>
    </div>
  );
}

function setup(over: Partial<ShortcutOptions> = {}) {
  const organize = {
    moveToTrash: vi.fn(() => Promise.resolve()),
    setFavorite: vi.fn(() => Promise.resolve()),
    setArchived: vi.fn(() => Promise.resolve()),
    pin: vi.fn(() => Promise.resolve()),
    unpin: vi.fn(() => Promise.resolve()),
  };
  const app = {
    organize,
    notify: vi.fn(),
    library: { index: { byId: new Map([['i1', ITEM]]) } },
  } as unknown as AppState;
  const options: ShortcutOptions = {
    enabled: true,
    items: [ITEM],
    selectedIds: ['i1'],
    selectAll: vi.fn(),
    clear: vi.fn(),
    move: vi.fn(),
    open: vi.fn(),
    trash: false,
    ...over,
  };
  render(
    <AppContext.Provider value={app}>
      <Harness options={options} />
    </AppContext.Provider>,
  );
  return { options, organize };
}

const card = () => screen.getByRole('option');

describe('library shortcuts', () => {
  it('move, open and trash from a card', () => {
    const { options, organize } = setup();
    fireEvent.keyDown(card(), { key: 'ArrowRight' });
    expect(options.move).toHaveBeenCalledWith('right', false);
    fireEvent.keyDown(card(), { key: 'Enter' });
    expect(options.open).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(card(), { key: 'Backspace' });
    expect(organize.moveToTrash).toHaveBeenCalledWith(['i1']);
  });

  it('trash from the grid itself, and move from the page with nothing focused', () => {
    const { options, organize } = setup();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Delete' });
    expect(organize.moveToTrash).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    expect(options.move).toHaveBeenCalledWith('down', false);
  });

  it('leave a key another control has used alone', () => {
    const { options, organize } = setup();
    const used = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    used.preventDefault();
    card().dispatchEvent(used);
    const del = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    del.preventDefault();
    card().dispatchEvent(del);
    expect(options.move).not.toHaveBeenCalled();
    expect(organize.moveToTrash).not.toHaveBeenCalled();
  });

  it.each([
    ['a radio of a radio group', () => screen.getByRole('radio', { name: 'Grid' })],
    ['a radio of a toggle group', () => screen.getByRole('radio', { name: 'Masonry' })],
    ['a slider', () => screen.getByRole('slider')],
    ['a tab', () => screen.getByRole('tab')],
    ['a toolbar button', () => screen.getByRole('button', { name: 'Captions' })],
    ['the inspector', () => screen.getByRole('button', { name: 'Swatch' })],
    ['a whiteboard', () => screen.getByText('Board')],
    ['a page button', () => screen.getByRole('button', { name: 'New row' })],
  ])('ignore the arrows, Enter, Space and Delete on %s', (_name, target) => {
    const { options, organize } = setup();
    for (const key of ['ArrowRight', 'ArrowDown', 'Enter', ' ', 'Backspace', 'Delete', 'f']) {
      fireEvent.keyDown(target(), { key });
    }
    expect(options.move).not.toHaveBeenCalled();
    expect(options.open).not.toHaveBeenCalled();
    expect(organize.moveToTrash).not.toHaveBeenCalled();
    expect(organize.setFavorite).not.toHaveBeenCalled();
  });

  it('let Enter and Space press a button inside a card', () => {
    const { options } = setup();
    const check = screen.getByRole('button', { name: 'Select' });
    const enter = fireEvent.keyDown(check, { key: 'Enter' });
    fireEvent.keyDown(check, { key: ' ' });
    expect(options.open).not.toHaveBeenCalled();
    // Not cancelled: the button still gets its click.
    expect(enter).toBe(true);
  });

  it('pin with P only on a collection page (WP-10.37)', () => {
    const feed = setup();
    fireEvent.keyDown(card(), { key: 'p' });
    expect(feed.organize.pin).not.toHaveBeenCalled();
    cleanup();
    const page = setup({ pins: true });
    fireEvent.keyDown(card(), { key: 'p' });
    expect(page.organize.pin).toHaveBeenCalledWith(['i1']);
  });

  it('trash nothing from the page with nothing focused', () => {
    const { organize } = setup();
    fireEvent.keyDown(document.body, { key: 'Backspace' });
    expect(organize.moveToTrash).not.toHaveBeenCalled();
  });
});
