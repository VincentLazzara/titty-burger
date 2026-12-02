// @vitest-environment jsdom
// vitest:page_rows (WP-10.14, phase-7 review cr #6): a collection page reads its own rows in a
// live query of its own, so an edit on the page (each keystroke, each whiteboard node) rebuilds
// neither the library index nor the library every other view reads, and an edit on another
// collection's page leaves this one's rows as they were (the same object: nothing re-renders).
// Dexie's liveQuery reads the global IndexedDB key ranges.
import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { uuid7 } from '@saver/extension/sync/hlc';
import { offlineAccount, seed } from '../test/account';
import { readCollectionPageRows, useLibrary, usePageRows } from './library';

const row = (id: string, fields: Record<string, unknown>) => ({
  id,
  created_at: '2026-11-07T10:00:00Z',
  updated_at: '2026-11-07T10:00:00Z',
  deleted_at: null,
  field_versions: {},
  ...fields,
});

async function setup() {
  const { account } = await offlineAccount(uuid7());
  const [home, attic, lamp] = [uuid7(), uuid7(), uuid7()];
  const [page, text, other, gone] = [uuid7(), uuid7(), uuid7(), uuid7()];
  await seed(account, [
    { entity: 'items', row: row(lamp, { type: 'image', title: 'Lamp' }) },
    { entity: 'collections', row: row(home, { name: 'Home' }) },
    { entity: 'collections', row: row(attic, { name: 'Attic' }) },
    { entity: 'page_blocks', row: row(page, { collection_id: home, kind: 'page' }) },
    { entity: 'page_blocks', row: row(text, { collection_id: home, kind: 'text' }) },
    {
      entity: 'page_blocks',
      row: {
        ...row(gone, { collection_id: home, kind: 'row' }),
        deleted_at: '2026-11-07T11:00:00Z',
      },
    },
    { entity: 'page_blocks', row: row(other, { collection_id: attic, kind: 'text' }) },
    {
      entity: 'collection_places',
      row: row(uuid7(), { collection_id: home, item_id: lamp, block_id: null }),
    },
    {
      entity: 'collection_places',
      row: row(uuid7(), { collection_id: attic, item_id: lamp, block_id: null }),
    },
  ]);
  return { account, home, attic, page, text, other, gone, lamp };
}

describe('a collection page’s own rows', () => {
  it('reads only that collection’s blocks (tombstones included) and places', async () => {
    const s = await setup();
    const rows = await readCollectionPageRows(s.account, s.home);
    expect(rows.blocks.map((b) => b.id).sort()).toEqual([s.page, s.text, s.gone].sort());
    expect(rows.places.map((p) => p.collection_id)).toEqual([s.home]);
    const none = await readCollectionPageRows(s.account, uuid7());
    expect(none).toEqual({ blocks: [], places: [], below: { blocks: [], places: [] } });
  });

  it('follows edits on its page, and keeps its rows when another page or the library changes', async () => {
    const s = await setup();
    const { result } = renderHook(() => usePageRows(s.account, s.home));
    await waitFor(() => expect(result.current).not.toBeNull());
    const first = result.current!;
    expect(first.blocks).toHaveLength(3);

    // Another collection's page and a library row change: same object, nothing to draw again.
    await s.account.write('page_blocks', s.other, { block_props: { doc: 'elsewhere' } });
    await s.account.write('items', s.lamp, { title: 'Brass lamp' });
    await new Promise((r) => setTimeout(r, 50));
    expect(result.current).toBe(first);

    // This page's text block: the new props come in.
    await s.account.write('page_blocks', s.text, { block_props: { doc: 'typed' } });
    await waitFor(() =>
      expect(result.current!.blocks.find((b) => b.id === s.text)?.block_props).toMatchObject({
        doc: 'typed',
      }),
    );
    expect(result.current).not.toBe(first);
  });

  it('has no rows for no collection, at once', async () => {
    const s = await setup();
    const { result } = renderHook(() => usePageRows(s.account, null));
    expect(result.current).toEqual({ blocks: [], places: [], below: { blocks: [], places: [] } });
  });

  it('switches to another collection’s rows', async () => {
    const s = await setup();
    const { result, rerender } = renderHook(({ id }) => usePageRows(s.account, id), {
      initialProps: { id: s.home },
    });
    await waitFor(() => expect(result.current?.blocks).toHaveLength(3));
    rerender({ id: s.attic });
    await waitFor(() => expect(result.current?.blocks.map((b) => b.id)).toEqual([s.other]));
    rerender({ id: s.home });
    await waitFor(() => expect(result.current?.blocks).toHaveLength(3));
  });
});

describe('the library every view reads', () => {
  it('is the same object after a page edit: page rows are not part of it', async () => {
    const s = await setup();
    const { result } = renderHook(() => useLibrary(s.account));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await waitFor(() => expect(result.current.index.byId.has(s.lamp)).toBe(true));
    const first = result.current;
    await s.account.write('page_blocks', s.text, { block_props: { doc: 'typed' } });
    await new Promise((r) => setTimeout(r, 80));
    expect(result.current).toBe(first);
    // A library change still comes in.
    await s.account.write('items', s.lamp, { title: 'Brass lamp' });
    await waitFor(() => expect(result.current.index.byId.get(s.lamp)?.title).toBe('Brass lamp'));
  });
});
