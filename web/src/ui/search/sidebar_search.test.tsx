// @vitest-environment jsdom
// vitest:sidebar_search (WP-10.21, R-06, R-07, R-08, audit #22, #25): ⌘K and `/` go to the field
// (⌘K also from a text field, and it unfolds a folded sidebar); `/` not from a text field, a
// dialog or the notebook; a search started in a collection stays there behind a removable chip;
// the results header; the plain-text and chip no-results copies; the Escape chain; muted filter
// swatches and no empty types in Filters.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@/messages/t';
import { COLOR_BUCKETS, filterSwatch, swatch } from '@/core/colors';
import { fakeApp, Shell, shellLibrary } from '@/ui/home/test_shell';
import { changeSearch, searchScope, useSearch, type SearchApi } from './context';
import { isSearchKey } from './keys';
import { NoResults, ResultsHeader } from './ResultsHeader';
import { matchRanges } from './highlight';
import { SidebarSearch } from './SidebarSearch';

beforeEach(() => {
  document.body.innerHTML = '';
});
afterEach(cleanup);

function key(init: KeyboardEventInit, target: Element = document.body) {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
}

describe('search keys', () => {
  it('take ⌘K and Ctrl+K from anywhere, even a text field', () => {
    const input = document.body.appendChild(document.createElement('input'));
    expect(isSearchKey(key({ key: 'k', metaKey: true }))).toBe('mod-k');
    expect(isSearchKey(key({ key: 'k', ctrlKey: true }, input))).toBe('mod-k');
    expect(isSearchKey(key({ key: 'K', metaKey: true, shiftKey: true }))).toBeNull();
  });

  it('leave ⌘K to a control that used it (the page editor makes a link)', () => {
    const e = key({ key: 'k', metaKey: true });
    e.preventDefault();
    expect(isSearchKey(e)).toBeNull();
  });

  it('take / only outside text fields, dialogs and the notebook', () => {
    expect(isSearchKey(key({ key: '/' }))).toBe('slash');
    const input = document.body.appendChild(document.createElement('input'));
    expect(isSearchKey(key({ key: '/' }, input))).toBeNull();
    const editor = document.body.appendChild(document.createElement('div'));
    editor.setAttribute('contenteditable', 'true');
    expect(isSearchKey(key({ key: '/' }, editor))).toBeNull();
    const notebook = document.body.appendChild(document.createElement('div'));
    notebook.setAttribute('data-notebook', '');
    const inside = notebook.appendChild(document.createElement('span'));
    expect(isSearchKey(key({ key: '/' }, inside))).toBeNull();
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    expect(isSearchKey(key({ key: '/' }))).toBeNull();
    // ⌘K still works with a dialog open.
    expect(isSearchKey(key({ key: 'k', metaKey: true }))).toBe('mod-k');
  });
});

describe('search state', () => {
  const empty = { chips: [], typing: '', within: null };

  it('stays in the collection or Trash it started in, until the chip is removed', () => {
    const inCollection = changeSearch(empty, { typing: 'lamp' }, { kind: 'collection', id: 'k1' });
    expect(inCollection.within).toEqual({ kind: 'collection', id: 'k1' });
    expect(searchScope(inCollection.within)).toEqual({ kind: 'collection', id: 'k1' });
    // More typing keeps the scope it started with, whatever the route says now.
    expect(changeSearch(inCollection, { typing: 'lamps' }, { kind: 'inbox' }).within).toEqual({
      kind: 'collection',
      id: 'k1',
    });
    expect(changeSearch(empty, { typing: 'x' }, { kind: 'trash' }).within).toEqual({
      kind: 'trash',
    });
    // From Home or any library view it searches everything.
    const home = changeSearch(empty, { chips: ['images'] }, { kind: 'inbox' });
    expect(home.within).toBeNull();
    expect(searchScope(home.within)).toEqual({ kind: 'all' });
    // Clearing ends it.
    expect(changeSearch(inCollection, { typing: '' }, { kind: 'inbox' }).within).toBeNull();
  });

  it('asks a folded sidebar to unfold before it focuses the field (⌘K, R-08)', async () => {
    const lib = shellLibrary();
    const onFocus = vi.fn();
    let api!: SearchApi;
    render(
      <Shell app={fakeApp(lib.index)} onFocus={onFocus} expose={(a) => (api = a)}>
        <SidebarSearch />
      </Shell>,
    );
    act(() => api.focus());
    expect(onFocus).toHaveBeenCalled();
    expect(document.activeElement?.hasAttribute('data-search')).toBe(true);
  });
});

/** The header with 12 results for chips, 2 for text. */
function Results() {
  const { chips } = useSearch();
  return (
    <ResultsHeader count={chips.length ? 12 : 2} lines={0} coverage="browser" notHereYet={0} />
  );
}

function renderField(origin = { kind: 'inbox' } as const) {
  const lib = shellLibrary();
  const onExit = vi.fn();
  let api!: SearchApi;
  render(
    <Shell app={fakeApp(lib.index)} origin={origin} onExit={onExit} expose={(a) => (api = a)}>
      <SidebarSearch />
      <Results />
      <NoResults />
    </Shell>,
  );
  return { lib, onExit, api: () => api, field: screen.getByRole('combobox') as HTMLInputElement };
}

describe('the sidebar field', () => {
  // Audit AU-1: the Filters button rendered only while the field had the focus, so Tab moved the
  // focus to it, the field's blur unmounted it and the focus fell to the body.
  it('keeps the Filters button mounted as the focus moves from the field to it', () => {
    const { field } = renderField();
    const button = () => screen.queryByRole('button', { name: 'Filters' });
    // Mounted before the field is focused, so the tab order never changes under the user.
    expect(button()).not.toBeNull();
    act(() => field.focus());
    const filters = button()!;
    act(() => filters.focus());
    expect(button()).toBe(filters);
    expect(document.activeElement).toBe(filters);
    expect(filters.isConnected).toBe(true);
  });

  // The stylesheet hides it once the focus leaves the search, unless data-shown says it is open
  // (its popover is a portal: the focus in it is outside the search box).
  it('keeps the Filters button shown while its popover has the focus', async () => {
    const { field } = renderField();
    act(() => field.focus());
    const button = screen.getByRole('button', { name: 'Filters' });
    expect(button.hasAttribute('data-shown')).toBe(false);
    await act(async () => {
      fireEvent.click(button);
    });
    const popover = document.querySelector<HTMLElement>('[data-search-filters]')!;
    act(() => popover.querySelector<HTMLElement>('button')?.focus());
    expect(document.activeElement && popover.contains(document.activeElement)).toBe(true);
    expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-shown')).toBe(true);
  });

  it('has a placeholder starting "Search" and turns a term into a chip on Return', () => {
    const { field, api } = renderField();
    expect(field.placeholder).toBe('Search');
    expect(field.hasAttribute('data-search')).toBe(true);
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'lamp' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(api().chips).toEqual(['lamp']);
    expect(api().typing).toBe('');
    expect(document.querySelector('[data-chip="lamp"]')).not.toBeNull();
  });

  it('steps back on Escape: suggestions, typing, chips, then out of the search', () => {
    const { field, api, onExit } = renderField();
    act(() => api().addChip('lamp'));
    fireEvent.focus(field);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.change(field, { target: { value: 'zzq' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(api().typing).toBe('');
    expect(api().chips).toEqual(['lamp']);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(api().chips).toEqual([]);
    expect(onExit).toHaveBeenCalledTimes(1);
    field.focus();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onExit).toHaveBeenCalledTimes(2);
  });

  it('shows the scope chip of a search started in a collection, and removing it widens it', () => {
    const lib = shellLibrary();
    let api!: SearchApi;
    render(
      <Shell
        app={fakeApp(lib.index)}
        origin={{ kind: 'collection', id: lib.collections[0].id }}
        expose={(a) => (api = a)}
      >
        <SidebarSearch />
      </Shell>,
    );
    act(() => api.setTyping('lamp'));
    const chip = document.querySelector('[data-search-within]')!;
    expect(chip.textContent).toContain('in Lisbon trip');
    fireEvent.click(
      screen.getByRole('button', { name: 'Search everything, not only Lisbon trip' }),
    );
    expect(api.within).toBeNull();
    expect(document.querySelector('[data-search-within]')).toBeNull();
  });
});

describe('results', () => {
  it('heads typed text with "Results for “lamp”" and chips alone with the count', () => {
    const { api } = renderField();
    act(() => api().setTyping('lamp'));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Results for “lamp”');
    act(() => {
      api().setTyping('');
      api().setChips(['images']);
    });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('12 results');
  });

  // Round 2 (journeys shot 10c): 'Results for “Pantry Closet” 0' over "1 line on a collection
  // page". The count beside the heading counts what the results show: cards and page lines.
  it('counts the page lines it shows with the cards', () => {
    let api!: SearchApi;
    render(
      <Shell app={fakeApp(shellLibrary().index)} expose={(a) => (api = a)}>
        <ResultsHeader count={0} lines={1} coverage="browser" notHereYet={0} />
      </Shell>,
    );
    act(() => api.setTyping('Pantry Closet'));
    const head = screen.getByRole('heading', { level: 1 });
    expect(head.textContent).toBe('Results for “Pantry Closet”');
    expect(head.nextElementSibling?.textContent).toBe('1');
    cleanup();
    render(
      <Shell app={fakeApp(shellLibrary().index)} expose={(a) => (api = a)}>
        <ResultsHeader count={2} lines={3} coverage="browser" notHereYet={0} />
      </Shell>,
    );
    act(() => api.setTyping('tram'));
    expect(screen.getByRole('heading', { level: 1 }).nextElementSibling?.textContent).toBe('5');
  });

  it('says what plain text found nothing for, and keeps the chip advice for chips', () => {
    const { api } = renderField();
    act(() => api().setTyping('lampzzqx'));
    expect(document.querySelector('[data-no-results]')?.textContent).toContain(
      'No results for “lampzzqx”.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(api().typing).toBe('');
    act(() => api().setChips(['images', '#nothing']));
    expect(document.querySelector('[data-no-results]')?.textContent).toContain(t('empty.search'));
  });

  it('marks the words that matched', () => {
    expect(matchRanges('Brass reading lamp', ['lamp'])).toEqual([[14, 18]]);
    expect(matchRanges('Lamps and lampshades', ['lamp'])).toEqual([
      [0, 4],
      [10, 14],
    ]);
    expect(matchRanges('clamp', ['lamp'])).toEqual([]);
  });
});

describe('filters', () => {
  it('mute the color swatches and keep the SaverCore swatch values', () => {
    for (const b of COLOR_BUCKETS) {
      expect(filterSwatch(b)).toMatch(/^#[0-9a-f]{6}$/);
      if (!['white', 'grey', 'black'].includes(b)) expect(filterSwatch(b)).not.toBe(swatch(b));
    }
    const sat = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const hi = Math.max(r, g, b);
      const lo = Math.min(r, g, b);
      const l = (hi + lo) / 2;
      return hi === lo ? 0 : (hi - lo) / (1 - Math.abs(2 * l - 1));
    };
    for (const b of ['red', 'green', 'cyan', 'magenta'] as const)
      expect(sat(filterSwatch(b))).toBeLessThan(0.5);
    expect(swatch('green')).toBe('#20df20');
  });

  it('offer only the types the library has', async () => {
    const { field } = renderField();
    fireEvent.focus(field);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    });
    const popover = document.querySelector('[data-search-filters]')!;
    const labels = [...popover.querySelectorAll('.sb-filter')].map((b) => b.textContent);
    expect(labels).toContain('Images');
    expect(labels).toContain('Bookmarks');
    expect(labels).not.toContain('Files');
    expect(labels).not.toContain('Reading');
  });
});
