// @vitest-environment jsdom
// vitest:ai_title_library (WP-10.38, ADR-0019): the library reads item_attributes, shows an item's
// AI name in place of its saved title, and local search still finds the saved title's words.
import 'fake-indexeddb/auto';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { uuid7 } from '@saver/extension/sync/hlc';
import { aiNameOn } from '@/core/ai_title';
import { offlineAccount, seed } from '../test/account';
import { useLibrary } from './library';

const row = (id: string, fields: Record<string, unknown>) => ({
  id,
  created_at: '2026-11-07T10:00:00Z',
  updated_at: '2026-11-07T10:00:00Z',
  deleted_at: null,
  field_versions: {},
  ...fields,
});

describe('AI names in the library', () => {
  it('shows the AI name and keeps the saved title searchable', async () => {
    const { account } = await offlineAccount(uuid7());
    const [shower, typed] = [uuid7(), uuid7()];
    const long = '13" Rainfall Shower System with Handheld, Brushed Nickel';
    await seed(account, [
      { entity: 'items', row: row(shower, { type: 'product', title: long }) },
      { entity: 'items', row: row(typed, { type: 'image', title: 'Poem from Grandma' }) },
      {
        entity: 'item_attributes',
        row: row(shower, {
          ai_title: 'Rainfall Shower System',
          ai_basis: long,
          ai_facts: { dimensions: '13 in' },
        }),
      },
      {
        entity: 'item_attributes',
        row: row(typed, { ai_title: 'Ink Poem', ai_basis: '(no subject) - 4' }),
      },
    ]);
    const { result } = renderHook(() => useLibrary(account));
    await waitFor(() => expect(result.current.ready).toBe(true));
    const index = result.current.index;
    const s = index.byId.get(shower)!;
    expect(s.title).toBe('Rainfall Shower System');
    expect(aiNameOn(s)?.original).toBe(long);
    expect(index.byId.get(typed)!.title).toBe('Poem from Grandma');
    expect(index.haystack(s)).toEqual(
      expect.arrayContaining(['rainfall', 'handheld', 'nickel', '13']),
    );
  });
});
