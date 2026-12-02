// @vitest-environment jsdom
// vitest:item_chips (Direction A): the details column's one row of chips under the note. The
// item's tags and collections are chips (with remove), then the dashed "+ Tag", which opens the
// tag input (Enter adds, Escape closes), and "+ Collection", which opens the menu of the
// collections it can join; the note pass's suggestion is the accent chip "Add to {name}?". No
// "Tags" or "Collections" heading and no "Not in a collection". An item in Trash shows its chips
// read-only, and nothing when it has none.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryApp } from '@/test/library_app';
import { AppContext, type AppState } from '@/ui/app/context';
import { libraryUndo } from '../undo';
import { CollectionChips } from './CollectionsField';
import { ItemChips } from './ItemChips';

// The item's attributes as a plain promise (the note pass's suggestion), not a Dexie live query.
vi.mock('@/data/live', async () => {
  const { useEffect, useState } = await import('react');
  return {
    useLive<T>(query: () => Promise<T>, deps: unknown[], initial: T): T {
      const [value, setValue] = useState(initial);
      useEffect(() => void query().then(setValue), deps);
      return value;
    },
  };
});

afterEach(() => cleanup());

const label = (norm: string) => ({
  norm,
  display: norm,
  addedByRule: false,
  ruleId: null,
  rowIds: [`row-${norm}`],
});

function setup(
  fields: Partial<Row> = {},
  { tags = ['oak'], member = ['c1'], attrs = null as Row | null, suggest = false } = {},
) {
  const item = { id: 'i1', type: 'image', title: 'Chair', deleted_at: null, ...fields } as Row;
  const organize = {
    updateTags: vi.fn(() => Promise.resolve()),
    updateCollections: vi.fn(() => Promise.resolve()),
  };
  const write = vi.fn(() => Promise.resolve());
  const app = {
    account: {
      store: { db: { rows: { get: () => Promise.resolve(attrs && { data: attrs }) } } },
      write,
    },
    organize,
    notify: vi.fn(),
    prefs: { collections: {} },
    library: {
      index: {
        labels: () => tags.map(label),
        tagNames: () => [label('oak'), label('olive'), label('ochre')],
        collections: [
          { id: 'c1', name: 'Kitchen' },
          { id: 'c2', name: 'Reading' },
        ],
        memberships: new Map([['i1', new Set(member)]]),
      },
      rules: [],
      ai: { collection_suggest: suggest },
    },
  } as unknown as AppState;
  render(
    <AppContext.Provider value={app}>
      <ItemChips item={item} />
    </AppContext.Provider>,
  );
  return { organize, write };
}

const group = () => screen.getByRole('group', { name: 'Tags and collections' });

describe('the chip row', () => {
  it('shows tags, then collections, then the dashed add chips, with no headings', () => {
    setup();
    const row = group();
    const chips = [...row.querySelectorAll('[data-chip], [data-add-chip]')].map(
      (c) => c.getAttribute('data-chip') ?? `+${c.getAttribute('data-add-chip')}`,
    );
    expect(chips).toEqual(['tag', 'collection', '+tag', '+collection']);
    expect(within(row).getByRole('link', { name: 'Kitchen' }).getAttribute('href')).toBe('#/c/c1');
    expect(row.textContent).not.toMatch(/Tags|Collections|Not in a collection/);
    expect(within(row).getByRole('button', { name: 'Add a tag' }).textContent).toBe('Tag');
    expect(within(row).getByRole('button', { name: 'Add to a collection' }).textContent).toBe(
      'Collection',
    );
  });

  it('says nothing for an item in no collection and with no tags but the add chips', () => {
    setup({}, { tags: [], member: [] });
    expect(group().textContent).toBe('TagCollection');
  });

  it('removes a tag and a collection from their chips', () => {
    const { organize } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Remove oak' }));
    expect(organize.updateTags).toHaveBeenCalledWith(['i1'], [], ['oak']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Kitchen' }));
    expect(organize.updateCollections).toHaveBeenCalledWith('i1', [], ['c1']);
  });

  it('opens the tag input from + Tag, suggests names, adds on Enter and closes on Escape', async () => {
    const { organize } = setup({}, { tags: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Add a tag' }));
    const input = screen.getByRole('textbox', { name: 'Add a tag' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'ol' } });
    expect(screen.getByRole('button', { name: 'olive' })).toBeTruthy();
    fireEvent.change(input, { target: { value: 'walnut' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(organize.updateTags).toHaveBeenCalledWith(['i1'], ['walnut'], []);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Add a tag' })).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a tag' })),
    );
  });

  it('adds to a collection from + Collection', async () => {
    const { organize } = setup();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Add to a collection' }), {
      key: 'Enter',
    });
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Kitchen' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Reading' }));
    expect(organize.updateCollections).toHaveBeenCalledWith('i1', ['c2'], []);
  });

  it('offers the note pass’s collection as an accent chip, and dismisses it', async () => {
    const attrs = { id: 'i1', ai_facts: { collection_id: 'c2' }, deleted_at: null } as Row;
    const { organize, write } = setup(
      { type: 'note' },
      { tags: [], member: [], attrs, suggest: true },
    );
    const add = await screen.findByRole('button', { name: 'Suggested collection: add to Reading' });
    expect(add.textContent).toBe('Add to Reading?');
    expect(add.closest('[data-chip="suggested"]')).not.toBeNull();
    fireEvent.click(add);
    expect(organize.updateCollections).toHaveBeenCalledWith('i1', ['c2'], []);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t suggest Reading' }));
    expect(write).toHaveBeenCalledWith('item_attributes', 'i1', {
      user_overrides: { ai_collection: false },
    });
  });

  it('is read-only in Trash, and not there when it would be empty', () => {
    setup({ deleted_at: '2026-11-01T00:00:00Z' });
    expect(screen.queryByRole('button', { name: 'Add a tag' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove oak' })).toBeNull();
    expect(group().textContent).toContain('oak');
    cleanup();
    setup({ deleted_at: '2026-11-01T00:00:00Z' }, { tags: [], member: [] });
    expect(screen.queryByRole('group', { name: 'Tags and collections' })).toBeNull();
  });

  // Round 2 review (2026-12-01): a collection chip's remove was on no undo stack, so ⌘Z right
  // after it undid an older, unrelated step. It is one step now, checked against the rows. Real
  // Organizer on an offline account.
  it('puts a collection chip’s remove on ⌘Z, and not once the item is back in it', async () => {
    const lib = await libraryApp({
      items: ['i1'],
      collections: { c1: 'Kitchen' },
      memberships: { i1: ['c1'] },
    });
    const library = await lib.read();
    const notify = vi.fn();
    const app = {
      account: lib.account,
      organize: lib.organize,
      notify,
      library,
      prefs: { collections: {} },
    } as unknown as AppState;
    render(
      <AppContext.Provider value={app}>
        <CollectionChips item={library.index.byId.get('i1')!} />
      </AppContext.Provider>,
    );
    libraryUndo.clear();
    libraryUndo.reader = lib.store;
    const older = vi.fn(() => Promise.resolve());
    libraryUndo.push({ undo: older });
    const push = vi.spyOn(libraryUndo, 'push');
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Remove from Kitchen' }));
      await vi.waitFor(() => expect(push).toHaveBeenCalled());
      expect(await lib.collectionsOf('i1')).toEqual([]);
      expect(notify.mock.lastCall![0]).toBe('Removed from Kitchen');
      expect(await libraryUndo.undo()).toBe(true);
      expect(await lib.collectionsOf('i1')).toEqual(['c1']);
      expect(older).not.toHaveBeenCalled();
      // Redone, then put back in Kitchen on another device: ⌘Z leaves it there, and says so.
      expect(await libraryUndo.redo()).toBe(true);
      await lib.organize.setMembership(true, ['i1'], 'c1');
      expect(await libraryUndo.undo()).toBe(false);
      expect(await lib.collectionsOf('i1')).toEqual(['c1']);
      expect(notify.mock.lastCall![0]).toBe('Changed since, so nothing to undo');
    } finally {
      push.mockRestore();
      libraryUndo.reader = null;
      libraryUndo.clear();
    }
  });
});
